# frozen_string_literal: true

require 'json'

module Granete
  module SketchUpExtension
    module Library
      # #1861 — the ONE way to resolve an existing furniture. Dimension and
      # material edits, component and hardware edits, opening/grip
      # convergence and the manufacturing inspection all resolve the same
      # target: its definition, its parameters, its design and ITS identity
      # (the server picks the furniture's own grip by it, #1532), plus the
      # edits the designer made inside it (AuthoringEdits).
      class FurnitureAuthoring
        Target = Struct.new(:definition, :parameters, :material_choices, :relationships, :edits,
                            :design_id, :furniture_instance_id, keyword_init: true)

        # The definition's fresh expansion. `placements` is the complete
        # manual set of the normalized snapshot; layout.hardware is only its
        # visual projection and omits hardware without a preview.
        Base = Struct.new(:layout, :placements, :relationships, keyword_init: true) do
          def boards
            layout.boards
          end
        end

        def initialize(catalog_provider:)
          @catalog_provider = catalog_provider
        end

        def target(definition:, parameters:, material_choices:, metadata:, design_id: nil)
          identity = metadata.is_a?(Hash) ? metadata['identity'].to_h : {}
          intent = metadata.is_a?(Hash) ? metadata['intent'].to_h : {}
          edits = metadata.is_a?(Hash) ? metadata[AuthoringEdits::METADATA_KEY] : nil
          stored_definition = intent['furnitureDefinitionId']
          edits = nil if stored_definition && stored_definition != definition['furniture_definition_id']
          Target.new(
            definition: definition, parameters: parameters || {}, material_choices: material_choices || {},
            relationships: metadata.is_a?(Hash) ? metadata['relationships'] : nil,
            edits: AuthoringEdits.normalize(edits), design_id: presence(design_id),
            furniture_instance_id: scoped_instance_id(identity, design_id)
          )
        end

        # nil = this catalog cannot resolve a composition (offline).
        def base(target)
          result = remote_base(target)
          if result
            snapshot = result.normalized_snapshot.to_h
            return Base.new(layout: result.layout, placements: snapshot['hardwarePlacements'].to_a,
                            relationships: snapshot['relationships'])
          end

          layout = native_layout(target)
          layout && Base.new(layout: layout, placements: layout_placements(layout), relationships: nil)
        end

        def furniture_request(target, composition, parameters: target.parameters,
                              relationships: target.relationships)
          request = {
            'furnitureDefinitionId' => target.definition['furniture_definition_id'] || target.definition['id'],
            'catalogRevision' => catalog_revision,
            'parameters' => parameters,
            'materialChoices' => target.material_choices,
            'components' => composition.components,
            'hardwarePlacements' => composition.hardware_placements
          }
          request['designId'] = target.design_id if target.design_id
          request['furnitureInstanceId'] = target.furniture_instance_id if target.furniture_instance_id
          request['relationships'] = relationships if relationships.is_a?(Array) && !relationships.empty?
          request
        end

        def submit(furniture, message_id:, idempotency_key:)
          return nil unless @catalog_provider.respond_to?(:resolve_authoring)

          @catalog_provider.resolve_authoring(
            AuthoringResolveRequest.build_request(message_id: message_id, idempotency_key: idempotency_key,
                                                  furniture: furniture)
          )
        end

        private

        def remote_base(target)
          return nil unless @catalog_provider.respond_to?(:authoring_base)

          @catalog_provider.authoring_base(
            target.definition['furniture_definition_id'], target.parameters, target.material_choices,
            target.design_id, target.furniture_instance_id
          )
        end

        def native_layout(target)
          return nil unless @catalog_provider.respond_to?(:resolved_native_layout)

          @catalog_provider.resolved_native_layout(
            target.definition['furniture_definition_id'], target.parameters, target.material_choices,
            *[target.design_id, target.furniture_instance_id].compact
          )
        end

        def layout_placements(layout)
          layout.hardware.filter_map do |placement|
            next if placement.placement_kind == 'derived'

            {
              'hardwarePlacementId' => placement.placement_id,
              'placementKind' => placement.placement_kind || 'manual',
              'catalogHardwareId' => placement.hardware_id,
              'hostComponentInstanceId' => placement.host_component_instance_id,
              'anchorFace' => placement.anchor_face || 'front',
              'offsetMm' => placement.offset_mm || [0.0, 0.0]
            }
          end
        end

        # The furniture id only means something inside its own design.
        def scoped_instance_id(identity, design_id)
          return nil unless presence(design_id)

          own_design = presence(identity['designId'])
          return nil if own_design && own_design != design_id.to_s

          presence(identity['furnitureInstanceId'])
        end

        def catalog_revision
          revision = @catalog_provider.catalog_revision if @catalog_provider.respond_to?(:catalog_revision)
          revision || 'workshop-current'
        end

        def presence(value)
          text = value.to_s.strip
          text.empty? ? nil : text
        end
      end
    end
  end
end
