# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Overlay
      # Read-only authoritative source for the inspection overlay (#470).
      # Submits the SAME #477 authoring resolve the mutation flow submits —
      # current definition, pinned catalog revision, persisted parameters/
      # material choices, occurrence identities and the manual hardware
      # placement set — WITHOUT applying any edit. Inspection adds no intent:
      # it observes the resolve the backend would produce for the furniture
      # as it stands.
      #
      # This is NOT a mutation: no coordinator, no SketchUp operation, no
      # metadata write. Correlation comes from #498 MessageIdentity so a
      # late/superseded answer can be discarded by the manager.
      class InspectionResolver
        def initialize(catalog_provider:, metadata_store_factory:, logger: nil)
          @catalog_provider = catalog_provider
          @metadata_store_factory = metadata_store_factory
          @authoring = Library::FurnitureAuthoring.new(catalog_provider: catalog_provider)
          @logger = logger
        end

        # Returns { result:, message_id: } for an ACCEPTED resolve; raises
        # Library::AuthoringResolveError (or LayoutResolutionError) on
        # rejection/unavailability so the caller maps it to UNAVAILABLE.
        # A CATALOG_REVISION_STALE rejection (the catalog drifted mid-session)
        # refetches the workshop catalog once and retries with the fresh pin;
        # the second stale answer propagates — never an implicit latest.
        def resolve(furniture_entity:, model:)
          perform_resolve(furniture_entity: furniture_entity, model: model)
        rescue Library::AuthoringResolveError => e
          raise unless stale_catalog_rejection?(e) && @catalog_provider.respond_to?(:refresh!)

          @logger&.info('authoring_catalog_stale_refetching', issues: e.issues.map(&:code))
          @catalog_provider.refresh!
          perform_resolve(furniture_entity: furniture_entity, model: model)
        end

        private

        def perform_resolve(furniture_entity:, model:)
          metadata = read_metadata(furniture_entity, model)
          definition = @catalog_provider.find_definition(definition_id_of(metadata))
          if definition.nil?
            raise Library::AuthoringResolveError,
                  'La definición del catálogo ya no está disponible para inspeccionar fabricación'
          end

          target = @authoring.target(
            definition: definition, parameters: metadata&.dig('intent', 'parameters'),
            material_choices: metadata&.dig('intent', 'materialChoices'),
            metadata: metadata, design_id: bound_design_id(model)
          )
          base = @authoring.base(target)
          if base.nil?
            raise Library::AuthoringResolveError,
                  'No hay resolve de composición disponible para este mueble; ' \
                  'la fabricación no puede inspeccionarse'
          end

          identity = Host::MessageIdentity.allocate
          composition = Library::AuthoringEdits.compose(base, target.edits, definition)
          result = @authoring.submit(@authoring.furniture_request(target, composition), **identity.slice(
            :message_id, :idempotency_key
          ))
          if result.nil?
            raise Library::AuthoringResolveError,
                  'La inspección de fabricación requiere el resolve autoritativo ' \
                  'del servidor; el catálogo local no la provee'
          end
          unless result.respond_to?(:accepted?) && result.accepted?
            raise Library::AuthoringResolveError,
                  'El servidor autoritativo no aceptó el resolve de inspección'
          end

          { result: result, message_id: identity[:message_id] }
        end

        # The design the model is bound to: the opening and the grip constrain
        # the fronts being inspected (#1264/#1532).
        def bound_design_id(model)
          return nil unless model.respond_to?(:get_attribute)

          Connection::ModelBinding::Store.new(model).read&.design_id
        end

        # Branches on the structured issue code (#477 rule), never on the
        # localized message text.
        def stale_catalog_rejection?(error)
          error.respond_to?(:issues) &&
            error.issues.any? { |issue| issue.respond_to?(:code) && issue.code == 'CATALOG_REVISION_STALE' }
        end

        def definition_id_of(metadata)
          metadata&.dig('intent', 'furnitureDefinitionId') ||
            metadata&.dig('identity', 'furnitureDefinitionId') ||
            metadata&.dig('definition', 'furniture_definition_id')
        end

        def read_metadata(entity, model)
          @metadata_store_factory.call(model).read(entity)
        end
      end
    end
  end
end
