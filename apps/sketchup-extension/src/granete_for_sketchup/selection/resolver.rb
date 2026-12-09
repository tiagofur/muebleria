# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Selection
      # Resolves a SketchUp selection entity into the canonical
      # SelectionContext (#476). Resolution is metadata-driven: Granete
      # identity comes exclusively from the namespaced semantic metadata
      # written by the builder; host locators (persistent_id/InstancePath)
      # are captured as technical evidence only and names are display
      # labels. Entities without Granete metadata — including arbitrary user
      # Groups/ComponentInstances — resolve to kind=unmanaged, never to a
      # guessed Granete part.
      #
      # ID namespaces are never collapsed: the server-owned Digital Thread
      # IDs (furnitureInstanceId/projectId/designId/baseRevisionId, #384)
      # are only read from their OWN metadata keys; until that binding
      # exists they stay nil while the local refs (instanceRef/projectRef/
      # sourceRevisionRef) carry the locator truth.
      # rubocop:disable-next Metrics/ClassLength
      class Resolver
        FURNITURE_METADATA_KINDS = %w[furnitureInstance bootstrapIntent].freeze
        CHILD_METADATA_KINDS = %w[componentInstance partInstance].freeze
        LEGACY_HARDWARE_SIGNAL = 'hostComponentInstanceId'
        ENTITY_CLASSES = %w[part hardware aggregate].freeze

        def initialize(metadata_store:, catalog_provider: nil, model_provider: nil)
          @metadata_store = metadata_store
          @catalog_provider = catalog_provider
          @model_provider = model_provider || default_model_provider
        end

        # entity nil (no selection) resolves to nil; any host entity resolves
        # to a SelectionContext, including kind=unmanaged.
        def resolve(entity)
          return nil if entity.nil?

          return with_capabilities(unmanaged_context(entity, 'none')) unless entity.respond_to?(:get_attribute)

          metadata = read_metadata(entity)
          return with_capabilities(unmanaged_context(entity, 'none')) if metadata.nil?

          kind = metadata['kind']
          context = if FURNITURE_METADATA_KINDS.include?(kind)
                      furniture_context(entity, metadata)
                    elsif CHILD_METADATA_KINDS.include?(kind)
                      child_context(entity, metadata)
                    else
                      unmanaged_context(entity, 'none')
                    end
          with_capabilities(context)
        end

        private

        def default_model_provider
          lambda do
            defined?(Sketchup) && Sketchup.respond_to?(:active_model) ? Sketchup.active_model : nil
          end
        end

        # Corrupt stored metadata fails closed to unmanaged with an honest
        # note — it is never interpreted as a managed identity.
        def read_metadata(entity)
          @metadata_store.read(entity)
        rescue Metadata::InvalidMetadataError
          nil
        end

        def furniture_context(entity, metadata)
          identity = metadata['identity'] || {}
          intent = metadata['intent'] || {}
          definition_id = intent['furnitureDefinitionId']
          definition = find_definition(definition_id)

          context = SelectionContext.new(
            kind: 'furniture',
            furniture_instance_id: identity['furnitureInstanceId'],
            furniture_instance_ref: identity['instanceRef'],
            furniture_definition_id: definition_id,
            project_id: identity['projectId'],
            project_ref: identity['projectRef'],
            design_id: identity['designId'],
            design_ref: identity['designRef'],
            base_revision_id: identity['baseRevisionId'],
            source_revision_ref: identity['sourceRevisionRef'],
            representation: native_component_instance?(entity) ? 'native' : 'legacy-group',
            host_locator: host_locator(entity),
            semantic_path: [display_name(entity, definition)],
            display: { 'name' => display_name(entity, definition) },
            definition: definition,
            parameters: intent['parameters'] || {},
            material_choices: intent['materialChoices'] || {},
            grip_run_breaks: intent['gripRunBreaks'].is_a?(Array) ? intent['gripRunBreaks'] : [],
            # #1046 S3 + #1258: grupos de herrajes que este mueble consume —
            # la unión de los roles de la definición (la misma proyección del
            # taller que ofrece el Configurador antes de insertar) y el
            # escaneo de hijos colocados (conteos y elección colocada,
            # fail-closed por hijo); la elección vigente es la explícita del
            # item (viaja en el mismo mapa materialChoices, #1153). La card
            # del mueble ofrece el cambio de modelo por grupo.
            hardware_groups: HardwareOptionGroups.groups_for_furniture(
              @metadata_store, entity,
              definition_roles: definition_option_roles(definition),
              item_choices: intent['materialChoices'] || {}
            )
          )
          publish_door_actors(context, entity, intent['parameters'] || {})
          context
        end

        # #529 / #1377: opening actors (doors and drawers) discovered from
        # managed metadata ride the payload so the Inspector card can offer
        # Abrir/Cerrar per detected door or drawer.
        # #1717: each actor carries the pose it REALLY has — the record the
        # motion adapter keeps on the entity itself — so the button is right
        # for every furniture and after saving and reopening the model.
        # #1574: each door also carries the side it REALLY hinges on, so the
        # card never invents it from the slot convention.
        def publish_door_actors(context, entity, parameters = {})
          scanned = DoorActors.scan(entity, @metadata_store)
          actors = []
          scanned.doors.each_with_index do |door, slot_index|
            actor = {
              'slotIndex' => slot_index, 'kind' => 'door',
              'isOpen' => Motion::PresentationPoseStore.open?(door)
            }
            side = door_swing_side(door, scanned.hardware_by_host["door-comp-#{slot_index}"],
                                   slot_index, scanned.doors.size, parameters)
            actor['swingSide'] = side if side
            actors << actor
          end
          insert_groups = bay_insert_groups(entity)
          scanned.drawers.each do |drawer|
            actors << drawer_actor(drawer, actors.size, insert_groups)
          end
          context.door_actors = actors
        rescue StandardError
          # Discovery is presentation affordance only: a scan failure must
          # never take the whole SelectionContext down.
          context.door_actors = []
        end

        # #1574: the hinge side of one door, in order of authority:
        #   1. the mounted hardware's real position (Motion::HingeSide — the
        #      very edge the motion adapter pivots on, so card and motion
        #      never disagree);
        #   2. the definition's doorSwing parameter, when the design has one
        #      ('left'/'right', or 'pair' ⇒ first door left, the rest right);
        #   3. nil — no fact to publish; the card keeps its internal
        #      convention and never labels a side it does not know.
        # Never names, roles or visual geometry other than hardware bounds.
        def door_swing_side(door, hardware, slot_index, door_count, parameters)
          mounted = Motion::HingeSide.from_mounted_hardware(door, hardware)
          return mounted if mounted

          swing = (parameters || {})['doorSwing'].to_s
          return swing if %w[left right].include?(swing)
          return slot_index.zero? ? 'left' : 'right' if swing == 'pair' && door_count >= 2

          nil
        end

        def definition_option_roles(definition)
          return [] unless definition

          Array(definition['hardwareRoles']) + Array(definition['agregadoRoles'])
        end

        def child_context(entity, metadata)
          identity = metadata['identity'] || {}
          intent = metadata['intent'] || {}
          entity_class = resolve_entity_class(intent)
          owner_ref = identity['furnitureInstanceRef']
          recovery, owner_entity = owner_recovery(entity, owner_ref)

          common = {
            furniture_instance_ref: owner_ref,
            host_locator: host_locator(entity, owner_entity),
            semantic_path: semantic_path(entity, owner_entity),
            display: child_display(entity, intent),
            owner_recovery: recovery,
            bay_insert: bay_insert_context(intent, identity, owner_entity)
          }

          case entity_class
          when 'hardware'
            hardware_context(metadata, common)
          when 'aggregate'
            SelectionContext.new(kind: 'aggregate', component_instance_id: identity['instanceRef'],
                                 **common)
          else
            SelectionContext.new(
              kind: 'part',
              component_instance_id: identity['instanceRef'],
              component_definition_id: identity['componentDefinitionId'],
              catalog_component_id: identity['catalogComponentId'],
              # #467: domain placement, resolved pose and the ENGINE-published
              # authoring capability of the occurrence, as stored at the last
              # rebuild. Affordance/display seeds only — the authoring
              # resolve re-reads the fresh authoritative layout.
              component_placement: intent['placement'],
              assembly_translation_mm: intent['assemblyTranslationMm'],
              authoring_capability: intent['authoringCapability'],
              **common
            )
          end
        end

        # #1583: a drawer whose bay offers inserts also names that bay and its
        # groups, so the furniture Inspector can list «Inserto por cajón»
        # without the user entering the furniture.
        def drawer_actor(drawer, slot_index, insert_groups)
          actor = {
            'slotIndex' => slot_index,
            'kind' => 'drawer',
            'label' => drawer.name,
            'isOpen' => Motion::PresentationPoseStore.open?(drawer.components.first)
          }
          codes = Array(insert_groups[drawer.bay_key.to_s])
          unless codes.empty?
            actor['bayKey'] = drawer.bay_key
            actor['insertGroupCodes'] = codes
          end
          actor
        end

        def bay_insert_groups(furniture_entity)
          return {} unless defined?(Metadata::AssemblyAccessoryGroups)
          return {} unless furniture_entity.respond_to?(:definition)

          Metadata::AssemblyAccessoryGroups.read(furniture_entity.definition)
        end

        # #1583: a piece of a drawer (box board, rail, insert) names its bay
        # through the assemblyInstanceId the layout gave it — an insert
        # sub-assembly `<bay>-acc-<group>` belongs to its base bay (#1555
        # contract suffix). The bay's insert groups come from the server
        # layout (Metadata::AssemblyAccessoryGroups); without them there is
        # no exception to offer and nothing is published (fail closed). The
        # owner's intent rides along so the Inspector can write the
        # exception on the furniture without a second lookup.
        def bay_insert_context(intent, identity, owner_entity)
          return nil unless owner_entity.respond_to?(:definition)

          raw = (intent['assemblyInstanceId'] || identity['assemblyInstanceId']).to_s.strip
          return nil if raw.empty?

          bay_key = raw.match?(/-acc-[a-z0-9_-]+\z/) ? raw.split('-acc-', 2).first.to_s : raw
          return nil if bay_key.strip.empty?
          return nil unless defined?(Metadata::AssemblyAccessoryGroups)

          codes = Array(Metadata::AssemblyAccessoryGroups.read(owner_entity.definition)[bay_key])
          return nil if codes.empty?

          owner_intent = (@metadata_store.read(owner_entity) || {})['intent'] || {}
          {
            'bayKey' => bay_key,
            'groupCodes' => codes,
            'furnitureDefinitionId' => owner_intent['furnitureDefinitionId'],
            'parameters' => owner_intent['parameters'] || {},
            'materialChoices' => owner_intent['materialChoices'] || {}
          }
        rescue StandardError
          nil
        end

        def hardware_context(metadata, common)
          identity = metadata['identity'] || {}
          intent = metadata['intent'] || {}
          placement_id = identity['hardwarePlacementId'] || identity['instanceRef']

          SelectionContext.new(
            kind: 'hardware',
            hardware_placement_id: placement_id,
            hardware_definition_id: intent['hardwareDefinitionId'],
            host_component_instance_id: intent[LEGACY_HARDWARE_SIGNAL],
            anchor_face: intent['anchorFace'],
            offset_mm: intent['offsetMm'],
            # Real #350 provenance from the layout contract; anything absent
            # or unrecognized stays 'unknown' and fails closed — the context
            # never guesses 'derived'.
            placement_kind: placement_kind(intent['placementKind']),
            option_role: intent['optionRole'],
            **common
          )
        end

        def placement_kind(kind)
          case kind
          when 'manual', 'derived' then kind
          else 'unknown'
          end
        end

        # Explicit entityClass wins. Metadata written before #476 has no
        # discriminator, so the legacy read uses the structured hardware host
        # binding — never names — until #416's migration refreshes it.
        def resolve_entity_class(intent)
          entity_class = intent['entityClass']
          return entity_class if ENTITY_CLASSES.include?(entity_class)

          intent[LEGACY_HARDWARE_SIGNAL] ? 'hardware' : 'part'
        end

        def unmanaged_context(entity, recovery)
          SelectionContext.new(
            kind: 'unmanaged',
            host_locator: host_locator(entity),
            display: { 'name' => display_name(entity) },
            owner_recovery: recovery
          )
        end

        def find_definition(definition_id)
          return nil if definition_id.nil? || !@catalog_provider.respond_to?(:find_definition)

          @catalog_provider.find_definition(definition_id)
        end

        # Owning-furniture recovery for a nested child, by descending trust:
        #
        #   path    — the host's real active editing path (Model#active_path,
        #             openable via Model#active_path= since SU 2020) roots at
        #             the furniture the user is actually inside: the selected
        #             child belongs to that editing context (active_entities),
        #             so the path root IS the owner — pre-#391 copies sharing
        #             definition and metadata are disambiguated by it;
        #   scan    — exactly ONE root entity carries the child's ref;
        #   ambiguous — several root entities carry the same ref (native
        #             copy/paste before #391): NEVER silently pick the first;
        #   none    — no root entity carries the ref (owner deleted, etc.).
        #
        # The semantic identity never depends on this recovery: the child
        # metadata already carries furnitureInstanceRef.
        def owner_recovery(entity, furniture_ref)
          owner = owner_from_active_path(entity, furniture_ref)
          return ['path', owner] if owner

          candidates = owner_scan_candidates(furniture_ref)
          case candidates.length
          when 1 then ['scan', candidates.first]
          when 0 then ['none', nil]
          else ['ambiguous', nil]
          end
        end

        def owner_from_active_path(_entity, furniture_ref)
          model = @model_provider.call
          return nil unless model.respond_to?(:active_path)

          path = model.active_path
          return nil unless path.is_a?(Array) && !path.empty?

          # Host reality: active_path holds the OPEN instance chain only —
          # the selected entity itself lives in active_entities and is NOT a
          # path member. The path ROOT is the top-level instance being
          # edited, i.e. the owner of everything selectable right now; the
          # ref match keeps an outdated/mismatched path from winning.
          root = path.first
          return nil unless root.respond_to?(:get_attribute)

          metadata = read_metadata(root)
          return nil unless FURNITURE_METADATA_KINDS.include?(metadata && metadata['kind'])
          return nil if furniture_ref && metadata.dig('identity', 'instanceRef') != furniture_ref

          root
        end

        def owner_scan_candidates(furniture_ref)
          return [] if furniture_ref.nil?

          model = @model_provider.call
          return [] unless model.respond_to?(:entities)

          # Managed furniture always lives at the model ROOT; active_entities
          # would be whatever context the user has open for editing, so this
          # read-only scan must stay on model.entities.
          model.entities.select do |candidate| # rubocop:disable SketchupSuggestions/ModelEntities
            next false unless candidate.respond_to?(:get_attribute)

            metadata = read_metadata(candidate)
            FURNITURE_METADATA_KINDS.include?(metadata && metadata['kind']) &&
              metadata.dig('identity', 'instanceRef') == furniture_ref
          end
        end

        def semantic_path(entity, owner_entity)
          path = []
          path << display_name(owner_entity) if owner_entity
          path << display_name(entity)
          path
        end

        def child_display(entity, intent)
          display = { 'name' => display_name(entity) }
          display['role'] = intent['semanticRole'] if intent['semanticRole']
          display
        end

        def display_name(entity, definition = nil)
          fallback = definition.is_a?(Hash) ? definition['name'] : nil
          name = entity.respond_to?(:name) ? entity.name : nil
          fallback || name
        end

        def host_locator(entity, owner_entity = nil)
          locator = {}
          locator['entityPersistentId'] = entity.persistent_id if entity.respond_to?(:persistent_id)
          locator['furniturePersistentId'] = owner_entity.persistent_id if owner_entity.respond_to?(:persistent_id)
          locator.empty? ? nil : locator
        end

        def native_component_instance?(entity)
          defined?(::Sketchup::ComponentInstance) && entity.is_a?(::Sketchup::ComponentInstance)
        end

        def with_capabilities(context)
          context.capabilities = CapabilityPolicy.compute(context)
          context
        end
      end
    end
  end
end
