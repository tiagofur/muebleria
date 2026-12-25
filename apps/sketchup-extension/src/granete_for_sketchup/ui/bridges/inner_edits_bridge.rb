# frozen_string_literal: true

# Salida de la guarda de publicación (#1864): volver a su definición los muebles
# con ediciones internas que el servidor todavía no guarda.
# Contrato: métodos de instancia incluidos en DialogController (ui/dialog_controller.rb).

module Granete
  module SketchUpExtension
    module UserInterface
      module InnerEditsBridge
        def register_inner_edits_callbacks(dialog)
          dialog.add_action_callback('discard_inner_edits') { |_c, p| handle_discard_inner_edits(dialog, p) }
        end

        # Exactly the furniture the designer confirmed, as ONE batch: one undo,
        # and no change at all when any of them cannot be rebuilt.
        def handle_discard_inner_edits(dialog, payload_json)
          payload = JSON.parse(payload_json.to_s)
          ids = Array(payload.is_a?(Hash) ? payload['furnitureInstanceIds'] : nil).map(&:to_s).uniq
          execute_bridge(dialog, 'onInnerEditsDiscarded', discard_inner_edits(ids))
        rescue StandardError => e
          @logger.error('discard_inner_edits_failed', error: e)
          execute_bridge(dialog, 'onInnerEditsDiscarded', { 'ok' => false, 'reason' => e.message })
        end

        private

        def discard_inner_edits(ids)
          store = @metadata_store_factory.call(active_model)
          edited = Connection::InnerEditsGuard.edited_ids(active_model, store, ids)
          return { 'ok' => true, 'count' => 0 } if edited.empty?

          commands = edited.map { |id| discard_inner_edits_command(store, id) }
          if commands.any?(&:nil?)
            return { 'ok' => false, 'reason' => 'la definición de un mueble ya no está en el catálogo' }
          end

          outcome = mutation_coordinator.execute_batch(commands)
          { 'ok' => outcome.committed?, 'count' => edited.length,
            'reason' => outcome.committed? ? nil : outcome.reason }
        end

        def discard_inner_edits_command(store, furniture_instance_id)
          entity = Connection::ProjectFurniture::ManagedFurniture.locate(
            active_model, store, furniture_instance_id
          )['entity']
          intent = store.read(entity)['intent'].to_h
          definition = @catalog_provider.find_definition(intent['furnitureDefinitionId'])
          return nil if definition.nil?

          target = { 'furnitureInstanceId' => furniture_instance_id }
          params = intent['parameters'].to_h
          choices = intent['materialChoices'].to_h
          Host::MutationCommand.new(
            name: 'update_furniture', operation_name: "Volver a la definición · #{definition['name']}",
            semantic_target: target,
            resolve: ->(ctx) { resolve_plain_definition(entity, definition, params, choices, ctx) },
            context_valid: -> { update_context_valid?(entity, target) },
            apply: lambda { |result, host_context|
              apply_update_result(host_context, entity, definition, params, choices, result,
                                  authoring_edits: Library::AuthoringEdits.empty)
            }
          )
        end

        def resolve_plain_definition(entity, definition, params, choices, request_context)
          target = furniture_authoring_target(entity, definition, params, choices)
          target.edits = Library::AuthoringEdits.empty
          result, = resolve_furniture_composition(target, request_context)
          return result if result

          raise Library::LayoutResolutionError, 'no se pudo resolver el mueble con el servidor'
        end
      end
    end
  end
end
