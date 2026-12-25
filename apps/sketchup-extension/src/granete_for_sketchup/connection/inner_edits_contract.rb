# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Connection
      module ProjectFurniture
        # #1863 — `inner_edits` on the wire (DesignInnerEdits) and the furniture's
        # own Library::AuthoringEdits: one mapping, and who wins when they differ.
        # A working item holds the plugin shape; nil means «nothing stated».
        module InnerEditsContract
          module_function

          # Absent → nil. A malformed set raises: dropping it would draw and cut
          # another furniture.
          def parse(raw)
            return nil if raw.nil?

            reject!(raw) unless raw.is_a?(Hash)
            { 'components' => hash!(raw['components']).transform_values { |list| parse_occurrences(list) },
              'hardware' => hash!(raw['hardware']).transform_values { |change| parse_hardware(change) } }
          end

          # {} is the explicit «no edits» statement.
          def to_wire(edits)
            set = Library::AuthoringEdits.normalize(edits)
            components = set['components'].transform_values do |list|
              list.map do |entry|
                { 'component_instance_id' => entry['componentInstanceId'],
                  'position_mm' => entry['positionMm'] }.compact
              end
            end
            hardware = set['hardware'].transform_values do |change|
              { 'catalog_hardware_id' => change['catalogHardwareId'], 'offset_mm' => change['offsetMm'] }.compact
            end
            { 'components' => components, 'hardware' => hardware.reject { |_id, change| change.empty? } }
              .reject { |_key, value| value.empty? }
          end

          # What this furniture carries in the model (possibly empty).
          def from_metadata(metadata)
            Library::AuthoringEdits.normalize(
              metadata.is_a?(Hash) ? metadata[Library::AuthoringEdits::METADATA_KEY] : nil
            )
          end

          # Local edits still waiting for their sync are what the designer sees:
          # they replace the server's, including «none». Otherwise the server's
          # stand, except that a set it never received (edited with a version
          # that did not send it) is stated for the first time.
          def apply_local!(item, local, intent, authoring_dirty:)
            return item if local.nil?

            unknown_to_server = Library::AuthoringEdits.empty?(item.inner_edits)
            return item if Library::AuthoringEdits.empty?(local) && unknown_to_server

            same_definition = intent['furnitureDefinitionId'] == item.furniture_definition_id
            item.inner_edits = local if authoring_dirty || (unknown_to_server && same_definition)
            item
          end

          # nil on the intended side keeps whatever the server holds.
          def equal?(server, intended)
            return true if intended.nil?

            comparable(to_wire(server)) == comparable(to_wire(intended))
          end

          def parse_occurrences(list)
            reject!(list) unless list.is_a?(Array)
            list.map do |entry|
              reject!(entry) unless entry.is_a?(Hash) && filled?(entry['component_instance_id'])
              position = entry['position_mm']
              reject!(entry) unless position.nil? || numbers?(position, 3, allow_nil: true)
              { 'componentInstanceId' => entry['component_instance_id'], 'positionMm' => position }.compact
            end
          end

          def parse_hardware(change)
            reject!(change) unless change.is_a?(Hash)
            hardware_id = change['catalog_hardware_id']
            offset = change['offset_mm']
            valid = (hardware_id.nil? || filled?(hardware_id)) && (offset.nil? || numbers?(offset, 2)) &&
                    !(hardware_id.nil? && offset.nil?)
            reject!(change) unless valid
            { 'catalogHardwareId' => hardware_id, 'offsetMm' => offset }.compact
          end

          def hash!(raw)
            return {} if raw.nil?

            raw.is_a?(Hash) ? raw : reject!(raw)
          end

          def filled?(value)
            value.is_a?(String) && !value.strip.empty?
          end

          def numbers?(value, length, allow_nil: false)
            value.is_a?(Array) && value.length == length &&
              value.all? { |number| number.is_a?(Numeric) || (allow_nil && number.nil?) }
          end

          def reject!(raw)
            raise Contract::ContractError, "inner_edits inválido: #{raw.inspect}"
          end

          def comparable(value)
            case value
            when Hash then value.transform_values { |entry| comparable(entry) }
            when Array then value.map { |entry| comparable(entry) }
            when Numeric then value.to_f
            else value
            end
          end
        end

        # Draws an existing unit again: restore, placement and its preview.
        module EditedUnitLayout
          module_function

          # The unit as it was left, edits included. An edited unit is never
          # drawn plain: without the server's answer nothing is placed.
          def resolve(catalog_provider, definition, parameters, material_choices, edits, design_id, unit_id)
            if Library::AuthoringEdits.empty?(edits)
              return WorkingCopyMerger.resolve_layout(catalog_provider, definition, parameters, material_choices,
                                                      design_id, unit_id)
            end

            edited_layout(
              Library::FurnitureAuthoring.new(catalog_provider: catalog_provider),
              Library::FurnitureAuthoring::Target.new(
                definition: definition, parameters: parameters, material_choices: material_choices || {},
                edits: edits, design_id: design_id, furniture_instance_id: unit_id
              )
            )
          rescue Library::LayoutResolutionError => e
            raise PlacementResolutionError,
                  "Granete no pudo resolver las piezas editadas de este mueble (#{e.message})"
          end

          def edited_layout(authoring, target)
            base = authoring.base(target)
            composition = base && Library::AuthoringEdits.compose(base, target.edits, target.definition)
            token = "place-#{Library::AuthoringEdits.generate_occurrence_id}"
            result = composition && authoring.submit(authoring.furniture_request(target, composition),
                                                     message_id: token, idempotency_key: token)
            return result.layout if result

            raise PlacementResolutionError,
                  'este mueble tiene piezas editadas y hace falta conexión con Granete para dibujarlo'
          end
        end
      end
    end
  end
end
