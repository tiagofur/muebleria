# frozen_string_literal: true

# #1584 slice 3 (ADR-0009 Amendment 2, §15.4) — «Cortar la gola». The
# designer splits a gola run by hand with the furniture selected: a break on
# its left or right side. The break is a placement fact, not a resolve input:
# no geometry changes. The bridge only records the authoring intent
# (intent['gripRunBreaks'] + the authoring-dirty flag) inside one undoable
# SketchUp operation; the design sync carries it to the working copy, where
# the server decides the runs (server authority).
# Contract: métodos de instancia incluidos en DialogController.
module Granete
  module SketchUpExtension
    module UserInterface
      module GripRunBreakBridge
        GRIP_RUN_BREAK_SIDES = %w[left right].freeze

        def register_grip_run_break_callbacks(dialog)
          dialog.add_action_callback('set_grip_run_breaks') { |_c, p| handle_set_grip_run_breaks(dialog, p) }
        end

        def handle_set_grip_run_breaks(dialog, payload_json)
          payload = payload_json.is_a?(String) ? JSON.parse(payload_json) : (payload_json || {})
          breaks = normalize_grip_run_breaks(payload['breaks'])
          result = write_grip_run_breaks(payload['instanceId'], breaks)
          execute_bridge(dialog, 'onGripRunBreaksResult', result)
        rescue ArgumentError, JSON::ParserError => e
          execute_bridge(dialog, 'onGripRunBreaksResult', { 'success' => false, 'error' => e.message })
        rescue StandardError => e
          @logger.error('grip_run_breaks_failed', error: e)
          execute_bridge(dialog, 'onGripRunBreaksResult', { 'success' => false, 'error' => e.message })
        end

        # Canonical sides: «left» before «right», no repeats; anything else
        # is rejected (never silently dropped).
        def normalize_grip_run_breaks(raw)
          raise ArgumentError, 'breaks debe ser una lista' unless raw.is_a?(Array)

          sides = raw.map { |side| side.to_s.strip }
          unknown = sides - GRIP_RUN_BREAK_SIDES
          raise ArgumentError, "corte de gola desconocido: #{unknown.first}" unless unknown.empty?

          GRIP_RUN_BREAK_SIDES.select { |side| sides.include?(side) }
        end

        private

        def write_grip_run_breaks(instance_id, breaks)
          model = active_model
          return { 'success' => false, 'error' => 'no hay un modelo activo' } unless model

          entity = find_target_furniture_entity(instance_id)
          store = @metadata_store_factory.call(model)
          metadata = entity && store.read(entity)
          unless metadata.is_a?(Hash) && metadata.dig('identity', 'instanceRef') == instance_id
            return { 'success' => false, 'error' => 'no se encontró el mueble seleccionado' }
          end

          model.start_operation('Cortar Gola', true)
          begin
            updated = JSON.parse(JSON.generate(metadata))
            updated['intent'] = updated['intent'].is_a?(Hash) ? updated['intent'] : {}
            updated['intent']['gripRunBreaks'] = breaks
            updated['authoringDirty'] = true
            store.write(entity, updated)
            model.commit_operation
          rescue StandardError
            model.abort_operation
            raise
          end
          { 'success' => true, 'instanceId' => instance_id, 'breaks' => breaks }
        end
      end
    end
  end
end
