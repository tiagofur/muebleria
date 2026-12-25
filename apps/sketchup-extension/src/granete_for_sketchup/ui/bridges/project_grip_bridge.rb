# frozen_string_literal: true

# #1535 — Project grip bridge (ADR-0009 Amendment 1 A2.3): transport for the
# «Agarre del proyecto» section (no selection), the per-furniture «Agarre»
# card and the batch exception. The plugin sends INTENT (style id / overrides)
# and paints what the server returns — it never resolves. Every write takes
# the project's grip_version as If-Match; a stale version answers 412 and the
# UI asks for a reload. Undo/redo re-send the previous/next SESSION intention
# as a server write (the server is the truth; SketchUp operations do not
# revert remote writes). State lives keyed by project: a late answer for
# another project is dropped without rendering.
# Contract: métodos de instancia incluidos en DialogController.
module Granete
  module SketchUpExtension
    module UserInterface
      # Session intention state for the project grip (#1535), keyed by
      # project: the undo/redo stacks and the last If-Match version per
      # project. Included by ProjectGripBridge.
      module ProjectGripSessionState
        def project_grip_undo_stack
          @project_grip_undo_stack ||= {}
        end

        def project_grip_redo_stack
          @project_grip_redo_stack ||= {}
        end

        def project_grip_versions
          @project_grip_versions ||= {}
        end

        def project_grip_version_for(project_id)
          project_grip_versions[project_id]
        end

        def project_grip_remember_version(project_id, grip)
          version = grip.is_a?(Hash) ? grip['gripVersion'] : nil
          project_grip_versions[project_id] = version if version.is_a?(Integer) && version >= 1
        end

        def project_grip_push_undo(project_id, intention)
          (project_grip_undo_stack[project_id] ||= []).push(intention)
          project_grip_redo_stack[project_id] = []
        end

        def project_grip_push_intention(project_id, direction, intention)
          return if intention.nil?

          (direction == :undo ? project_grip_undo_stack : project_grip_redo_stack)[project_id] ||= []
          (direction == :undo ? project_grip_undo_stack : project_grip_redo_stack)[project_id].push(intention)
        end

        def project_grip_pop_undo(project_id)
          (project_grip_undo_stack[project_id] ||= []).pop
        end

        def project_grip_pop_redo(project_id)
          (project_grip_redo_stack[project_id] ||= []).pop
        end

        def project_grip_can_undo?(project_id)
          !(project_grip_undo_stack[project_id] || []).empty?
        end

        def project_grip_can_redo?(project_id)
          !(project_grip_redo_stack[project_id] || []).empty?
        end
      end

      # rubocop:disable Metrics/ModuleLength
      # (same allowance as DesignOpeningGeometryBridge: five transport
      # callbacks for the Agarre surfaces; the session state lives in its own
      # module above)
      module ProjectGripBridge
        include ProjectGripSessionState

        def register_project_grip_callbacks(dialog)
          dialog.add_action_callback('get_project_grip') do |_c, payload|
            handle_get_project_grip(dialog, payload)
          end
          dialog.add_action_callback('apply_project_grip_style') do |_c, payload|
            handle_apply_project_grip_style(dialog, payload)
          end
          dialog.add_action_callback('apply_project_grip_furniture') do |_c, payload|
            handle_apply_project_grip_furniture(dialog, payload)
          end
          dialog.add_action_callback('undo_project_grip') do |_c, payload|
            handle_undo_project_grip(dialog, payload)
          end
          dialog.add_action_callback('redo_project_grip') do |_c, payload|
            handle_redo_project_grip(dialog, payload)
          end
        end

        # Payload {requestId, projectId} → onProjectGrip {requestId, status,
        # projectId, grip?, styles?}. Only answers for the BOUND project.
        def handle_get_project_grip(dialog, payload_json)
          payload = parse_bridge_payload(payload_json)
          request_id = payload['requestId']
          stored, refusal = project_grip_bound_context(payload)
          return execute_bridge(dialog, 'onProjectGrip', refusal.merge('requestId' => request_id)) if refusal

          answer = {
            'requestId' => request_id,
            'status' => 'ok',
            'projectId' => stored,
            'grip' => project_grip_service.get_project_grip(stored),
            'styles' => project_grip_service.fetch_grip_styles
          }
          project_grip_remember_version(stored, answer['grip'])
          execute_bridge(dialog, 'onProjectGrip', answer)
        rescue ::Granete::SketchUpExtension::Connection::ProjectFurniture::Service::Error => e
          execute_bridge(dialog, 'onProjectGrip', project_grip_error_answer(e, request_id, stored))
        rescue StandardError => e
          @logger.error('project_grip_get_failed', error: e)
          execute_bridge(dialog, 'onProjectGrip',
                         { 'requestId' => request_id, 'status' => 'error', 'projectId' => stored,
                           'reason' => e.message })
        end

        # Payload {requestId, projectId, gripStyleId} → onProjectGripApplied.
        # Undoable: the previous style rides the session intention stack.
        def handle_apply_project_grip_style(dialog, payload_json)
          payload = parse_bridge_payload(payload_json)
          request_id = payload['requestId']
          stored, refusal = project_grip_bound_context(payload)
          return execute_bridge(dialog, 'onProjectGripApplied', refusal.merge('requestId' => request_id)) if refusal

          style_id = payload['gripStyleId']
          style_id = nil if style_id.to_s.strip.empty?
          previous = payload['previousStyleId']
          previous = nil if previous.to_s.strip.empty?
          version = project_grip_version_for(stored)
          grip = project_grip_service.put_project_grip_style(stored, style_id, expected_version: version)
          project_grip_remember_version(stored, grip)
          # Undo re-applies the style in force BEFORE this pick — but a
          # project WITHOUT a prior style has nothing to undo toward (the
          # server rejects null styles with 400): no intention is armed, so
          # Deshacer never offers an impossible action (r2 MAJOR).
          unless previous.nil?
            project_grip_push_undo(stored, { 'kind' => 'style', 'styleId' => previous,
                                             'revert' => { 'kind' => 'style', 'styleId' => style_id } })
          end
          execute_bridge(dialog, 'onProjectGripApplied', {
                           'requestId' => request_id, 'status' => 'ok',
                           'projectId' => stored, 'grip' => grip,
                           'canUndo' => project_grip_can_undo?(stored),
                           'model' => project_grip_converge_model
                         })
        rescue ::Granete::SketchUpExtension::Connection::ProjectFurniture::Service::Error => e
          execute_bridge(dialog, 'onProjectGripApplied', project_grip_error_answer(e, request_id, stored))
        rescue StandardError => e
          @logger.error('project_grip_style_failed', error: e)
          execute_bridge(dialog, 'onProjectGripApplied',
                         { 'requestId' => request_id, 'status' => 'error', 'projectId' => stored,
                           'reason' => e.message })
        end

        # Payload {requestId, projectId, overrides:[{furnitureInstanceId,
        # gripStyleId|null}]} → onProjectGripApplied. N furniture in ONE
        # server operation (batch exception).
        def handle_apply_project_grip_furniture(dialog, payload_json)
          payload = parse_bridge_payload(payload_json)
          request_id = payload['requestId']
          stored, refusal = project_grip_bound_context(payload)
          return execute_bridge(dialog, 'onProjectGripApplied', refusal.merge('requestId' => request_id)) if refusal

          overrides = payload['overrides'].is_a?(Array) ? payload['overrides'] : []
          version = project_grip_version_for(stored)
          grip = project_grip_service.put_project_grip_furniture(stored, overrides, expected_version: version)
          project_grip_remember_version(stored, grip)
          execute_bridge(dialog, 'onProjectGripApplied', {
                           'requestId' => request_id, 'status' => 'ok',
                           'projectId' => stored, 'grip' => grip,
                           'canUndo' => project_grip_can_undo?(stored),
                           'model' => project_grip_converge_model
                         })
        rescue ::Granete::SketchUpExtension::Connection::ProjectFurniture::Service::Error => e
          execute_bridge(dialog, 'onProjectGripApplied', project_grip_error_answer(e, request_id, stored))
        rescue StandardError => e
          @logger.error('project_grip_furniture_failed', error: e)
          execute_bridge(dialog, 'onProjectGripApplied',
                         { 'requestId' => request_id, 'status' => 'error', 'projectId' => stored,
                           'reason' => e.message })
        end

        # Undo = the previous session intention re-sent as a server write
        # (style only; furniture overrides converge through a new style pick
        # or «Volver al del proyecto»). Redo = the intention the undo
        # replaced. Both carry the fresh If-Match from the last response.
        def handle_undo_project_grip(dialog, payload_json)
          project_grip_replay_intention(dialog, payload_json, :undo)
        end

        def handle_redo_project_grip(dialog, payload_json)
          project_grip_replay_intention(dialog, payload_json, :redo)
        end

        private

        # #1683 — after a COMMITTED grip write, the model converges to the
        # fresh grip truth: every PLACED furniture of the bound design
        # rebuilds through the same design-pinned resolve the opening
        # convergence owns (#1264) — the server resolves each unit's
        # EFFECTIVE grip (its override, else the project snapshot) and the
        # fronts/profiles/handles follow. ONE batch, single undo. The server
        # write is already committed: a convergence failure NEVER reverts it
        # — the honest outcome rides the bridge answer for the card to show.
        def project_grip_converge_model
          stored = design_opening_binding_store.read
          return { 'status' => 'skipped', 'reason' => 'modelo sin diseño vinculado' } unless stored

          items = Array(design_opening_placer.service.get_working_copy(stored.design_id)&.items)
          return { 'status' => 'skipped', 'reason' => 'diseño sin muebles' } if items.empty?
          return { 'status' => 'skipped' } unless active_model.respond_to?(:entities)

          targets, _matched, skipped_definition = collect_placed_design_targets(active_model, items)
          commands = targets.filter_map do |target|
            design_opening_rebuild_command(target[:root], target[:definition], stored.design_id)
          end
          if commands.empty?
            # The #1264 distinction, not a collapsed reason: a unit whose
            # definition left the local catalog is a different honest absence
            # than a unit that is simply not placed.
            reason = if skipped_definition.positive?
                       "la definición del mueble no está en el catálogo local (#{skipped_definition})"
                     else
                       'muebles no colocados'
                     end
            return { 'status' => 'unchanged', 'reason' => reason }
          end

          outcome = mutation_coordinator.execute_batch(commands)
          if outcome.outcome == 'committed'
            { 'status' => 'converged', 'units' => commands.length }
          else
            { 'status' => 'failed', 'reason' => outcome.reason.to_s }
          end
        rescue StandardError => e
          @logger.error('project_grip_convergence_failed', error: e)
          { 'status' => 'failed', 'reason' => e.message }
        end

        def project_grip_replay_intention(dialog, payload_json, direction)
          payload = parse_bridge_payload(payload_json)
          request_id = payload['requestId']
          stored, refusal = project_grip_bound_context(payload)
          callback = direction == :undo ? 'onProjectGripUndone' : 'onProjectGripRedone'
          return execute_bridge(dialog, callback, refusal.merge('requestId' => request_id)) if refusal

          intention = direction == :undo ? project_grip_pop_undo(stored) : project_grip_pop_redo(stored)
          if intention.nil?
            return execute_bridge(dialog, callback,
                                  { 'requestId' => request_id, 'status' => 'noop', 'projectId' => stored })
          end

          version = project_grip_version_for(stored)
          grip = project_grip_service.put_project_grip_style(stored, intention['styleId'], expected_version: version)
          project_grip_remember_version(stored, grip)
          opposite = direction == :undo ? :redo : :undo
          project_grip_push_intention(stored, opposite, project_grip_reversed(intention))
          intention = nil
          execute_bridge(dialog, callback, {
                           'requestId' => request_id, 'status' => 'ok',
                           'projectId' => stored, 'grip' => grip,
                           'canUndo' => project_grip_can_undo?(stored),
                           'canRedo' => project_grip_can_redo?(stored),
                           'model' => project_grip_converge_model
                         })
        rescue ::Granete::SketchUpExtension::Connection::ProjectFurniture::Service::Error => e
          # A refused replay (422 GRIP_STYLE_NOT_OFFERED, …) is NOT re-armed:
          # the JS revokes Deshacer on the 422, so the impossible action
          # stops being offered in a loop (r3: the r2 fix never landed).
          # Without connection or after a conflict nothing changed: it stays.
          project_grip_push_intention(stored, direction, intention) unless e.status == 422
          execute_bridge(dialog, callback, project_grip_error_answer(e, request_id, stored))
        rescue StandardError => e
          @logger.error('project_grip_replay_failed', error: e)
          execute_bridge(dialog, callback,
                         { 'requestId' => request_id, 'status' => 'error', 'projectId' => stored,
                           'reason' => e.message })
        end

        # Undoing a replayed intention goes back to the style it replaced.
        def project_grip_reversed(intention)
          reverted = intention['revert']
          return nil unless reverted

          reverted.merge('revert' => intention.except('revert'))
        end

        # The bound project is the ONLY project this dialog answers for.
        def project_grip_bound_context(payload)
          binding = Connection::ModelBinding::Store.new(active_model).read
          unless binding && binding.project_id.to_s != ''
            # Echo the requested projectId: the JS accepts() requires it to
            # process the answer (clear inflight/appliedInflight + show the
            # error) — without it the write channel dead-locks on a rebind
            # race (reviewer MINOR: third false delivery claim closed).
            return [nil, { 'status' => 'unbound', 'reason' => 'conectá este modelo a un proyecto primero',
                           'projectId' => payload['projectId'].to_s }]
          end

          bound_project = binding.project_id.to_s
          requested = payload['projectId'].to_s
          if requested != '' && requested != bound_project
            return [nil, { 'status' => 'stale_binding', 'reason' => 'el proyecto cambió; recargá el inspector',
                           'projectId' => bound_project }]
          end

          [bound_project, nil]
        end

        def project_grip_service
          placer = @project_furniture_placer
          raise 'servicio de working copy no disponible' unless placer

          placer.service
        end

        def parse_bridge_payload(payload_json)
          payload_json.is_a?(String) ? JSON.parse(payload_json) : (payload_json || {})
        end

        def project_grip_error_answer(error, request_id, project_id)
          {
            'requestId' => request_id,
            'status' => 'error',
            'projectId' => project_id,
            'reason' => error.message,
            'reasonCode' => error.respond_to?(:details) && error.details.is_a?(Hash) ? error.details['reason'] : nil,
            'httpStatus' => error.respond_to?(:status) ? error.status : nil
          }
        end
      end
      # rubocop:enable Metrics/ModuleLength
    end
  end
end
