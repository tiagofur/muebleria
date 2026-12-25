# frozen_string_literal: true

module Granete
  module SketchUpExtension
    class Application # rubocop:disable Metrics/ClassLength
      attr_reader :auth_provider, :transport, :session

      def initialize( # rubocop:disable Metrics/AbcSize, Metrics/MethodLength
        transport: nil,
        auth_provider: nil,
        logger: SafeLogger.new,
        session_provider: nil,
        catalog_provider: nil,
        model_binding_connector: nil,
        project_furniture_placer: nil,
        duplicate_resolver: nil,
        entities_observer: nil
      )
        @logger = logger
        @session = session_provider || Auth::DeviceProvider.new(logger: logger)
        @transport = transport || @session.transport
        @auth_provider = auth_provider || @session
        @model_binding_connector = model_binding_connector || Connection::ModelBinding::Connector.new(
          store_factory: -> { Connection::ModelBinding::Store.new(active_model) },
          service: Connection::ModelBinding::Service.new(
            transport: @transport,
            auth_provider: @auth_provider,
            logger: logger
          ),
          logger: logger
        )
        resolved_catalog_provider = catalog_provider || Library::RemoteCatalogProvider.new(
          transport: @transport,
          auth_provider: @auth_provider,
          fallback_provider: Library::StaticCatalogProvider.new,
          logger: logger
        )
        # #1102 LIB-AUTH Slice D: LibraryStore (#774) wakes up as the
        # consumer's release pin. Boot refresh is best-effort — an offline or
        # failing sync keeps the previous pin, so the consumer stays on the
        # release it already has until its own successful update.
        if resolved_catalog_provider.respond_to?(:library_pin_provider=)
          library_store = Library::LibraryStore.new
          release_api_client = Library::ReleaseApiClient.new(
            transport: @transport, auth_provider: @auth_provider, logger: logger
          )
          library_synchronizer = Library::LibrarySynchronizer.new(
            store: library_store, api_client: release_api_client,
            plugin_version: EXTENSION_VERSION
          )
          @library_pin = Library::ConsumerPin.new(
            store: library_store, api_client: release_api_client,
            synchronizer: library_synchronizer, auth_provider: @auth_provider,
            logger: logger
          )
          @library_store = library_store
          wire_library_mode_header(library_store)
          resolved_catalog_provider.library_pin_provider = lambda do
            # Dev mode (bibliotecario tool): NO pin → the server resolves the
            # authoring state (the draft), exactly like the pre-release
            # plugin. The pin only governs consumer-style resolves.
            return nil if library_store.dev_mode?

            org = @auth_provider.respond_to?(:current_organization_id) ? @auth_provider.current_organization_id : nil
            org.to_s.strip.empty? ? nil : library_store.current_release_id(org)
          end
        end
        # #1189: one per-file position journal shared by the placer (writes at
        # confirmed placement syncs, forget on terminal remove) and the
        # position sync coordinator (writes at every confirmed readback).
        @position_journal = Connection::PositionJournal::Store.new
        # #1883: one memory of what was confirmed, shared by every writer.
        @undone_authoring = Connection::UndoneAuthoring.new(
          binding_store_factory: ->(model) { Connection::ModelBinding::Store.new(model) },
          metadata_store_factory: method(:metadata_store)
        )
        @project_furniture_placer = project_furniture_placer || build_project_furniture_placer(
          resolved_catalog_provider
        )
        @host_reconciliation = @project_furniture_placer.host_reconciliation if
          @project_furniture_placer.respond_to?(:host_reconciliation)
        @duplicate_resolver = duplicate_resolver || Connection::DuplicateResolver.new(
          model_provider: method(:active_model),
          binding_store_factory: -> { Connection::ModelBinding::Store.new(active_model) },
          model_binding_service: @model_binding_connector.service,
          service: @project_furniture_placer.service,
          metadata_store_factory: method(:metadata_store),
          logger: @logger
        )
        @entities_observer = entities_observer || Observers::EntitiesObserver.new(
          duplicate_resolver: @duplicate_resolver,
          model_provider: method(:active_model)
        )
        # #392 / DT-8: staged revision publication. The base advancer is the
        # binding connector's adopt_authoritative_base — the binding base
        # only ever advances from the server-authoritative answer.
        @design_publish_service = Connection::DesignPublish::Service.new(
          transport: @transport,
          auth_provider: @auth_provider,
          logger: logger
        )
        @design_publisher = Connection::DesignPublish::Publisher.new(
          model_provider: method(:active_model),
          binding_store_factory: ->(model) { Connection::ModelBinding::Store.new(model) },
          duplicate_resolver: @duplicate_resolver,
          service: @design_publish_service,
          working_copy_service: @project_furniture_placer.service,
          host_reconciliation: @host_reconciliation,
          undone_authoring: @undone_authoring,
          base_advancer: -> { @model_binding_connector.adopt_authoritative_base },
          metadata_store_factory: method(:metadata_store),
          logger: logger
        )
        # #466 design-wide publish gate: canonical #392 publication scope
        # (the SAME ManifestBuilder inventory the publisher manifests)
        # composed with the shared tracker's authoritative states. Ruby owns
        # the scope; the dialog only receives the projection.
        mutation_coordinator = build_mutation_coordinator(logger)
        @publication_preflight_gate = Host::PublicationPreflightGate.new(
          scope_provider: method(:publication_scope_items),
          host_reconciliation: @host_reconciliation,
          tracker: mutation_coordinator.preflight_tracker,
          logger: logger
        )
        commercial_projection_service = Connection::CommercialProjection::Service.new(
          transport: @transport,
          auth_provider: @auth_provider,
          logger: logger
        )
        commercial_entry = Connection::CommercialEntry.build(
          transport: @transport, auth_provider: @auth_provider, model_provider: method(:active_model),
          connector: @model_binding_connector, logger: logger
        )
        @save_awareness = Host::SaveAwareness.new(
          binding_store_factory: ->(model) { Connection::ModelBinding::Store.new(model) }
        )
        @position_sync_coordinator = Connection::PositionSyncCoordinator.new(
          model_provider: method(:active_model),
          binding_store_factory: ->(model) { Connection::ModelBinding::Store.new(model) },
          service: @project_furniture_placer.service,
          metadata_store_factory: method(:metadata_store),
          host_reconciliation: @host_reconciliation,
          intent_store: @project_furniture_placer.intent_store,
          mutation_coordinator: mutation_coordinator,
          undone_authoring: @undone_authoring,
          position_journal: @position_journal,
          logger: logger
        )
        @dialog = UserInterface::DialogController.new(
          logger: logger,
          status_provider: method(:connection_status),
          metadata_store_factory: method(:metadata_store),
          catalog_provider: resolved_catalog_provider,
          session: @session,
          model_binding_connector: @model_binding_connector,
          project_furniture_placer: @project_furniture_placer,
          duplicate_resolver: @duplicate_resolver,
          entities_observer: @entities_observer,
          design_publisher: @design_publisher,
          mutation_coordinator: mutation_coordinator,
          publication_gate: @publication_preflight_gate,
          host_reconciliation: @host_reconciliation,
          save_awareness: @save_awareness,
          position_sync_coordinator: @position_sync_coordinator,
          # #731 PR2: the design-wide validation batch consumes the SAME
          # canonical publication scope the gate and publisher manifest.
          publication_scope_provider: method(:publication_scope_items),
          commercial_projection_service: commercial_projection_service,
          project_bootstrap: commercial_entry[:project_bootstrap], initial_quote: commercial_entry[:initial_quote],
          design_sync_synchronizer: Connection::DesignSync::Synchronizer.new(
            model_provider: method(:active_model),
            binding_store_factory: ->(model) { Connection::ModelBinding::Store.new(model) },
            model_binding_service: @model_binding_connector.service,
            service: @project_furniture_placer.service,
            metadata_store_factory: method(:metadata_store),
            undone_authoring: @undone_authoring,
            logger: logger
          )
        )
        @undo_observer = Host::UndoObserver.new(
          memory: @undone_authoring, logger: logger,
          on_change: ->(_model) { @dialog.handle_authoring_reverted }
        )
        @save_awareness_lifecycle = Host::SaveAwarenessLifecycle.new(
          model_provider: method(:active_model), state: @save_awareness, logger: logger,
          on_change: ->(event, model) { @dialog.handle_host_model_event(event, model) }
        )
        @lifecycle = Lifecycle.new(
          open_dialog: method(:open_dialog),
          close_dialog: method(:close_dialog),
          migrate_models: method(:open_migration_review),
          toggle_library_dev_mode: method(:toggle_library_dev_mode),
          draw_room_walls: method(:draw_room_walls),
          add_room_opening: method(:add_room_opening),
          logger: logger
        )
      end

      def start
        @lifecycle.start
        @save_awareness_lifecycle.start
        @undo_observer.rebind(active_model)
        refresh_library_pin
        self
      end

      # #1102 Slice D: best-effort boot sync of the consumer's library
      # release. Never blocks or fails the startup — the pin (and therefore
      # the resolve) simply stays on the last successfully synced release.
      def refresh_library_pin
        return unless @library_pin
        return if @library_store&.dev_mode?

        @library_pin.refresh!
      rescue StandardError => e
        @logger&.warn('library_pin_refresh_failed', error: e)
      end

      # #1102 restante 2: the bibliotecario dev-mode toggle — resolves the
      # AUTHORING state (draft, unpublished edits included) and pauses the
      # boot sync. Persists in the LibraryStore dir; the menu reflects it.
      # #1598: turning it ON needs the server-confirmed capability (admin and
      # ingeniero); turning it OFF only returns to the published release, so
      # it is always allowed. The server refuses the draft on its own — this
      # is presentation, not the control.
      def toggle_library_dev_mode
        return nil unless @library_store

        unless @library_store.dev_mode? || library_dev_mode_permitted?(current_session_status)
          @logger&.info('library_dev_mode_denied')
          return 'DENIED'
        end

        @library_store.set_dev_mode!(!@library_store.dev_mode?)
        state = @library_store.dev_mode? ? 'ON' : 'OFF'
        @logger&.info('library_dev_mode_toggled', state: state)
        state
      end

      # #1669 PS-6: «Granete: dibujar muros» — the room walls published beside
      # the manifest. Site geometry only; never furniture.
      def draw_room_walls
        model = active_model
        return nil unless model

        model.select_tool(Tools::RoomWallTool.new(model: model, logger: @logger))
      end

      # #1674 PS-11: «Granete: agregar ventana / puerta / pasaje» on a wall.
      def add_room_opening(kind)
        model = active_model
        return nil unless model

        model.select_tool(Tools::RoomOpeningTool.new(model: model, kind: kind, logger: @logger))
      end

      def shutdown
        @position_sync_coordinator.shutdown
        @undo_observer.detach
        @save_awareness_lifecycle.shutdown
        @lifecycle.shutdown
      end

      def started?
        @lifecycle.started?
      end

      def open_dialog
        @dialog.show
      end

      # #416: menu entry for the legacy-model migration review.
      def open_migration_review
        @dialog.handle_migration_review
      end

      def close_dialog
        @dialog.close
      end

      def handle_active_model_change(model)
        @undo_observer.rebind(model)
        @save_awareness_lifecycle.rebind(model)
        @position_sync_coordinator.rebind(model) if @dialog&.visible?
      end

      # Windows opens documents in the same model object: nothing confirmed
      # for the previous one speaks for this one (#1883).
      def handle_document_opened(model)
        @undone_authoring.forget(model)
      end

      def metadata_store(model)
        Metadata::Store.new(model)
      end

      # Canonical #392 publication scope for the design-wide publish gate
      # (#466): the SAME ManifestBuilder inventory the publisher will put
      # in the manifest — exclusively managed FurnitureInstances bound to
      # the model's project. nil whenever the scope cannot be established
      # (no model, no binding, unreadable metadata): the gate then fails
      # closed instead of guessing a scope.
      def publication_scope_items
        model = active_model
        return nil unless model

        binding = Connection::ModelBinding::Store.new(model).read
        return nil unless binding

        manifest = Connection::DesignPublish::ManifestBuilder.build(
          model, binding, metadata_store(model),
          sketchup_version: Sketchup.respond_to?(:version) ? Sketchup.version : 'unknown',
          plugin_version: Granete::SketchUpExtension::EXTENSION_VERSION
        )
        manifest['items']
      end

      # The model binding always resolves against whichever document is
      # active at call time, so switching models switches binding context.
      attr_reader :model_binding_connector, :duplicate_resolver, :entities_observer

      private

      # #1599: while dev mode is ON every request says so; the server marks
      # the project it creates or syncs (recommendation only).
      def wire_library_mode_header(library_store)
        return unless @transport.respond_to?(:library_mode_provider=)

        @transport.library_mode_provider = -> { library_store.dev_mode? ? 'draft' : nil }
      end

      # #498 / SU-HOST-1: the ONE shared host mutation coordinator every
      # managed authoring mutation flows through (#466–#471 plug commands
      # into it; they never clone it).
      def build_mutation_coordinator(logger)
        Host::AuthoringMutationCoordinator.new(
          model_provider: method(:active_model),
          logger: logger,
          selection_restorer: Host::SelectionRestore.new(
            metadata_store_factory: method(:metadata_store),
            model_provider: method(:active_model),
            logger: logger
          )
        )
      end

      # #389 / DT-5: Place existing project units. The placer reuses the
      # binding connector's service for base revalidation and the same
      # builder/metadata/catalog authorities as insertion — no parallel
      # resolution path.
      def build_project_furniture_placer(catalog_provider)
        texture_cache = Assets::TextureCache.new(transport: @transport, auth_provider: @auth_provider)
        hardware_downloader = Assets::HardwareAssetDownloader.new(
          transport: @transport,
          auth_provider: @auth_provider,
          logger: @logger
        )
        asset_loader = Assets::AssetLoader.new(
          downloader: hardware_downloader,
          logger: @logger
        )
        Connection::ProjectFurniture::Placer.new(
          model_provider: method(:active_model),
          binding_store_factory: ->(model) { Connection::ModelBinding::Store.new(model) },
          model_binding_service: @model_binding_connector.service,
          service: Connection::ProjectFurniture::Service.new(
            transport: @transport,
            auth_provider: @auth_provider,
            logger: @logger
          ),
          metadata_store_factory: method(:metadata_store),
          catalog_provider: catalog_provider,
          furniture_builder_factory: lambda { |model|
            Model::FurnitureBuilder.new(
              metadata_store: metadata_store(model),
              asset_loader: asset_loader,
              texture_cache: texture_cache
            )
          },
          position_journal: @position_journal,
          undone_authoring: @undone_authoring,
          logger: @logger
        )
      end

      def active_model
        Sketchup.active_model if defined?(Sketchup) && Sketchup.respond_to?(:active_model)
      end

      def connection_status
        session_status = current_session_status
        if session_status && session_status['state'] == 'logged_in'
          revoke_library_dev_mode_without_permission(session_status)
          license = session_status['license'] || {}
          {
            'state' => 'logged_in',
            'heading' => 'Sesión iniciada',
            'message' => "Biblioteca del taller conectada (#{license['plan'] || 'sin plan'}).",
            'server_url' => session_status['server_url'],
            'user' => session_status['user'],
            'license' => license,
            'organization' => session_status['organization'],
            'library' => library_status_payload
          }
        elsif transport.configured? && auth_provider.configured?
          {
            'state' => 'configured',
            'heading' => 'Conexión configurada',
            'message' => 'La conexión está configurada. Granete conserva la validación industrial.'
          }
        else
          {
            'state' => 'disabled',
            'heading' => 'Sin sesión iniciada',
            'message' => 'Iniciá sesión con tu cuenta del taller más abajo en esta ' \
                         'pestaña para cargar su biblioteca de muebles. Sin sesión, ' \
                         'la extensión funciona con el catálogo local de respaldo.'
          }
        end
      end

      def current_session_status
        @session.respond_to?(:status) ? @session.status : nil
      end

      # Fail closed: only an explicit server-confirmed `true` grants it.
      def library_dev_mode_permitted?(session_status)
        capabilities = session_status.is_a?(Hash) ? session_status['capabilities'] : nil
        capabilities.is_a?(Hash) && capabilities['can_use_library_dev_mode'] == true
      end

      # #1598: the dev-mode flag lives in this machine, not in the account. A
      # session whose server-confirmed profile lacks the capability cannot
      # keep a dev mode someone else left ON: the pin returns to the
      # published release and the user is told. An unconfirmed profile
      # (offline, expired) changes nothing here — the server refuses the
      # draft resolve on its own.
      def revoke_library_dev_mode_without_permission(session_status)
        return unless @library_store&.dev_mode?
        return if session_status['user'].nil? || session_status['organization'].nil?
        return if library_dev_mode_permitted?(session_status)

        @library_store.set_dev_mode!(false)
        @logger&.info('library_dev_mode_revoked')
        refresh_library_pin
        notify_user('Modo dev de biblioteca apagado: es sólo para administración e ingeniería. ' \
                    'Granete vuelve a la biblioteca publicada.')
      rescue StandardError => e
        @logger&.warn('library_dev_mode_revoke_failed', error: e)
      end

      def notify_user(message)
        ::UI.messagebox(message) if defined?(::UI) && ::UI.respond_to?(:messagebox)
      end

      # #1160: projection of the consumer's local library pin for the session
      # card. Structured data only — the JS renders the human label (same
      # pattern as license/organization). Reads the on-disk store pointer +
      # manifest; no network and no invented version: a failed read is nil
      # and the dialog renders the unknown placeholder.
      def library_status_payload
        return nil unless @library_store

        org = @auth_provider.respond_to?(:current_organization_id) ? @auth_provider.current_organization_id : nil
        return nil if org.to_s.strip.empty?

        return { 'devMode' => true, 'releaseId' => nil, 'version' => nil } if @library_store.dev_mode?

        release_id = @library_store.current_release_id(org)
        version = release_id ? manifest_library_version(release_id) : nil
        { 'devMode' => false, 'releaseId' => release_id, 'version' => version }
      rescue StandardError => e
        @logger.warn('library_status_read_failed', error: e)
        nil
      end

      def manifest_library_version(release_id)
        manifest = @library_store.read_manifest(release_id)
        manifest && manifest['libraryVersion']
      end
    end
  end
end
