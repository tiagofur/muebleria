# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Host
      class DuplicateSubmitError < StandardError; end
      class SupersededResponseError < StandardError; end
      class NoPendingRequestError < StandardError; end
      class AtomicityViolationError < StandardError; end
      class CancelledError < StandardError; end

      # THE shared host mutation coordinator (#498 / SU-HOST-1). One
      # domain-neutral orchestrator executes every managed authoring
      # mutation (#466–#471 plug commands into it; they never clone it):
      #
      #   validate semantic target → editing_intent → allocate correlation →
      #   resolving → authoritative resolve (#477 contract) → reject
      #   malformed/stale/superseded/wrong-context → ONE SketchUp operation
      #   (OperationJournal) → apply accepted hierarchy → metadata written
      #   inside the operation by the builder → restore semantic selection →
      #   invalidate preflight → committed.
      #
      # Any failure aborts (or never starts the operation) and the previous
      # valid hierarchy/metadata survives. Current geometry is NEVER deleted
      # before an authoritative resolve succeeds. #execute never raises for
      # resolve/apply failures — it returns the terminal MutationOutcome.
      # rubocop:disable-next Metrics/ClassLength
      class AuthoringMutationCoordinator
        attr_reader :interaction_state, :last_outcome, :pending_request_context, :preflight_tracker

        def initialize(model_provider:, logger:, selection_restorer: nil, preflight_tracker: nil)
          @model_provider = model_provider
          @logger = logger
          @selection_restorer = selection_restorer
          @preflight_tracker = preflight_tracker || PreflightTracker.new
          @interaction_state = InteractionState.new
          @pending = nil
          @last_outcome = nil
        end

        def state
          @interaction_state.state
        end

        def busy?
          @interaction_state.busy?
        end

        # Synchronous pipeline used by the dialog bridge. A second submit
        # while a mutation is in flight is soft-cancelled: no state change,
        # no host operation (double-click guard).
        def execute(command, command_message_id: nil)
          return duplicate_outcome(command) if busy?

          request_context = begin_resolve(command)
          result = resolve_phase(command, request_context)
          return result if result.is_a?(MutationOutcome)

          complete(command, request_context, result, command_message_id: command_message_id)
        rescue StandardError
          release_after_failure!
          raise
        end

        # #471: ONE user batch command = N authoritative resolves BEFORE any
        # host mutation, then ONE journal operation applying every accepted
        # rebuild. All-or-nothing with a single coherent undo (AC §16 /
        # DW §17): a resolve failure touches nothing, a stale member blocks
        # the whole batch, and an apply failure aborts the one operation so
        # the previous valid state survives. The UI gets ONE outcome — it
        # can never report N applied when fewer succeeded.
        def execute_batch(commands, command_message_id: nil)
          first = commands.first
          return duplicate_outcome(first) if busy?

          @interaction_state.transition!('editing_intent')
          @interaction_state.transition!('resolving')
          request_contexts = commands.map do
            identity = MessageIdentity.allocate
            { message_id: identity[:message_id], idempotency_key: identity[:idempotency_key] }
          end
          @pending = { command: first, context: request_contexts.first }
          @pending_request_context = request_contexts.first
          log_event('batch_mutation_resolving', first, request_contexts.first,
                    size: commands.length)

          results = []
          commands.each_with_index do |command, index|
            result = resolve_batch_member(command, request_contexts[index])
            return result if result.is_a?(MutationOutcome)

            results << result
          end
          complete_batch(commands, request_contexts, results, command_message_id: command_message_id)
        rescue StandardError
          release_after_failure!
          raise
        end

        # Async pair (late-response proof + future #467/#468 flows): parks
        # the command at `resolving` with allocated correlation and returns
        # the request context. The response MUST come back through
        # #deliver_response, which validates it against the CURRENT pending
        # request — a response for an older command can never pass.
        def begin_resolve(command)
          raise DuplicateSubmitError, 'otra mutación está en curso' if busy?

          target = CommandContract.parse_semantic_target(command.semantic_target)
          # Built before the first transition: a command that cannot describe
          # its furniture never leaves the machine busy (#1858).
          furniture = command.build_furniture_request
          @interaction_state.transition!('editing_intent')
          @interaction_state.transition!('resolving')
          identity = MessageIdentity.allocate
          context = {
            message_id: identity[:message_id],
            idempotency_key: identity[:idempotency_key],
            furniture: furniture,
            semantic_target: target
          }
          @pending = { command: command, context: context }
          @pending_request_context = context
          log_event('mutation_resolving', command, context)
          context
        end

        # Validates a resolve response envelope against the CURRENT pending
        # request. A late response (older inReplyToMessageId) raises
        # SupersededResponseError and can never reach the host; correlation
        # completeness/matching is enforced by the #477 contract parser.
        def deliver_response(envelope)
          pending = @pending
          raise NoPendingRequestError, 'no hay una mutación pendiente' unless pending

          if late_response?(envelope, pending[:context][:message_id])
            raise SupersededResponseError,
                  "respuesta tardía para #{envelope['inReplyToMessageId'].inspect} " \
                  "(pendiente: #{pending[:context][:message_id].inspect})"
          end

          Library::AuthoringResolveContract.parse!(
            envelope,
            expected_request: {
              'messageId' => pending[:context][:message_id],
              'idempotencyKey' => pending[:context][:idempotency_key]
            }
          )
        end

        # Deliberately cancels the currently in-flight request so the coordinator
        # returns to idle. An accidental second submit still raises or returns
        # duplicate_outcome; this method is for intentional user cancellations or
        # supersession by a newer command.
        def cancel_current!(reason: 'cancelled')
          return unless busy?

          if @interaction_state.can_transition?('cancelled')
            @interaction_state.transition!('cancelled')
            log_event('mutation_cancelled', @pending[:command], @pending[:context], reason: reason) if @pending
            @interaction_state.finish!
          end
          @pending = nil
          @pending_request_context = nil
        end

        # Intentional supersession (#498 / BLOCKER 3): parks command B as current
        # after superseding any pending command A before A's resolve returns.
        # When A's response arrives later, #deliver_response rejects it as
        # SupersededResponseError, and #complete discards it with zero host ops.
        def supersede_pending!(command)
          if busy?
            if @pending
              log_event('mutation_superseded', @pending[:command], @pending[:context],
                        superseded_by: command.name)
            end
            cancel_current!(reason: 'superseded_by_newer_command')
          end
          begin_resolve(command)
        end

        # Applies an accepted result for the CURRENT pending command. A
        # complete() for a superseded command returns a stale outcome without
        # touching the newer command's state or the host.
        # rubocop:disable-next Metrics/MethodLength, Metrics/AbcSize, Lint/UnusedMethodArgument
        def complete(command, request_context, result, command_message_id: nil)
          unless pending_matches?(command, request_context)
            # A late completion for a superseded command returns a stale
            # outcome WITHOUT touching the newer command's pending request
            # or state machine.
            log_event('mutation_superseded_late_result', command, nil)
            return superseded_outcome(command)
          end
          unless command.context_still_valid?
            @interaction_state.transition!('stale')
            return finish_with(
              build_outcome(command, 'stale', category: 'stale_conflict',
                                              reason: 'el contexto semántico cambió durante el resolve',
                                              request_context: request_context)
            )
          end

          @interaction_state.transition!('applying_host_mutation')
          journal = OperationJournal.new(@model_provider.call)
          op_name = operation_name_for(command)
          begin
            journal.start_operation(op_name, true)
            apply_result = command.apply_accepted_state(result, journal.host_context)
            journal.commit_operation
            verify_atomicity!(journal)
            restore_selection(command, result)
            invalidate_preflight(command, result, request_context)
            @interaction_state.transition!('committed')
            log_event('mutation_committed', command, request_context,
                      host_operations: journal.started_count, resolve_kind: resolve_kind_of(result))
            finish_with(
              build_outcome(command, 'committed', result: apply_result,
                                                  request_context: request_context, resolved: result)
            )
          rescue MutationCommand::ApplyRefused => e
            journal.abort_if_open!
            @interaction_state.transition!('aborted')
            log_event('mutation_refused', command, request_context, reason: e.message)
            finish_with(
              build_outcome(command, 'aborted', category: 'invalid_authoring_input', reason: e.message,
                                                request_context: request_context)
            )
          rescue StandardError => e
            journal.abort_if_open!
            @interaction_state.transition!('aborted')
            log_event('mutation_host_apply_failed', command, request_context, error: e.message)
            finish_with(
              build_outcome(command, 'aborted', category: 'host_apply_failure', reason: e.message,
                                                request_context: request_context)
            )
          end
        end

        private

        # An unexpected error before the host apply must not leave the runtime
        # busy: every later edit would answer «otra mutación está en curso»
        # until SketchUp restarts.
        def release_after_failure!
          cancel_current!(reason: 'unexpected_error')
        end

        def operation_name_for(command)
          if command.respond_to?(:operation_name) && command.operation_name
            command.operation_name
          else
            "Granete · #{command.name}"
          end
        end

        # Resolve stage: authoritative answer, or a terminal outcome when
        # the resolve was rejected/unavailable/stale/cancelled.
        def resolve_phase(command, request_context)
          result = command.resolve_intent(request_context)
          unless result.respond_to?(:accepted?) && result.accepted?
            issues = result.respond_to?(:issues) ? result.issues : []
            raise Library::AuthoringResolveError.new(
              'el resolve no devolvió un resultado aceptado',
              status: 422,
              issues: issues
            )
          end

          result
        rescue CancelledError => e
          @interaction_state.transition!('cancelled')
          log_event('mutation_cancelled', command, request_context, reason: e.message)
          finish_with(build_outcome(command, 'cancelled', reason: e.message, request_context: request_context))
        rescue StandardError => e
          resolve_failed(command, request_context, e)
        end

        # #1858: nothing has touched the host yet, so EVERY resolve error ends
        # in a terminal outcome and returns the machine to idle. An error that
        # escaped here left it at `resolving` and refused every later edit.
        def resolve_failed(command, request_context, error, event_prefix: 'mutation', reason: error.message)
          category = ErrorTaxonomy.category_for(error)
          outcome_name = case category
                         when 'network_unavailable', 'authentication', 'license_capability' then 'unavailable'
                         when 'stale_conflict' then 'stale'
                         else 'rejected'
                         end
          @interaction_state.transition!(outcome_name)
          log_event("#{event_prefix}_#{outcome_name}", command, request_context,
                    category: category, error: error.message)
          finish_with(
            build_outcome(command, outcome_name, category: category, reason: reason,
                                                 issues: issues_of(error), request_context: request_context)
          )
        end

        # ONE operation per accepted mutation, enforced by the journal; the
        # builder writes accepted metadata INSIDE that same operation, so a
        # failure can never leave new geometry + old metadata.
        def verify_atomicity!(journal)
          return if journal.started_count == 1 && journal.committed_count == 1

          raise AtomicityViolationError,
                'una mutación aceptada debe ser exactamente UNA operación SketchUp ' \
                "(starts=#{journal.started_count} commits=#{journal.committed_count})"
        end

        # One member of a batch resolve. Failure attributes the member ref —
        # the batch is one command, so the whole batch stops here having
        # touched nothing on the host.
        def resolve_batch_member(command, request_context)
          result = command.resolve_intent(request_context)
          unless result.respond_to?(:accepted?) && result.accepted?
            issues = result.respond_to?(:issues) ? result.issues : []
            raise Library::AuthoringResolveError.new(
              'el resolve no devolvió un resultado aceptado',
              status: 422,
              issues: issues
            )
          end
          result
        rescue CancelledError => e
          @interaction_state.transition!('cancelled')
          log_event('batch_mutation_cancelled', command, request_context, reason: e.message)
          finish_with(build_outcome(command, 'cancelled', reason: e.message, request_context: request_context))
        rescue StandardError => e
          resolve_failed(command, request_context, e,
                         event_prefix: 'batch_mutation',
                         reason: "lote detenido en #{batch_member_ref(command)}: #{e.message}")
        end

        # Batch completion: every member context must still be valid, then
        # ONE journal operation carries every accepted rebuild — the single
        # coherent undo of the whole user action.
        def complete_batch(commands, request_contexts, results, command_message_id: nil)
          _ = command_message_id
          stale = batch_stale_member(commands)
          if stale
            command, index = stale
            @interaction_state.transition!('stale')
            return finish_with(
              build_outcome(command, 'stale', category: 'stale_conflict',
                                              reason: "el contexto de #{batch_member_ref(command)} " \
                                                      'cambió durante el resolve del lote',
                                              request_context: request_contexts[index])
            )
          end

          @interaction_state.transition!('applying_host_mutation')
          journal = OperationJournal.new(@model_provider.call)
          begin
            applied = apply_batch_members(commands, results, journal)
            post_commit_batch(commands, request_contexts, results, journal)
            finish_with(
              build_outcome(commands.first, 'committed',
                            result: { 'batch' => true, 'applied' => applied.length, 'items' => applied },
                            request_context: request_contexts.first, resolved: results.first)
            )
          rescue MutationCommand::ApplyRefused => e
            finish_aborted_batch(commands, request_contexts, journal,
                                 category: 'invalid_authoring_input',
                                 reason: "lote rechazado: #{e.message}", event: 'refused')
          rescue StandardError => e
            finish_aborted_batch(commands, request_contexts, journal,
                                 category: 'host_apply_failure',
                                 reason: "lote abortado: #{e.message}", event: 'host_apply_failed',
                                 error: e.message)
          end
        end

        # Applies every accepted rebuild inside the ONE journal operation.
        def apply_batch_members(commands, results, journal)
          journal.start_operation("Granete · Editar lote (#{commands.length} muebles)", true)
          applied = commands.each_with_index.map do |command, index|
            command.apply_accepted_state(results[index], journal.host_context)
          end
          journal.commit_operation
          verify_atomicity!(journal)
          applied
        end

        # Post-commit work: preflight invalidation rides each member
        # exactly as a single mutation would, but the SELECTION is restored
        # as one batch — restore_many locates every member by semantic
        # identity (rebuilds replace wrappers) with ONE clear, so the
        # multi-selection survives the Apply instead of collapsing to the
        # last restored member.
        def post_commit_batch(commands, request_contexts, results, journal)
          restore_batch_selection(commands)
          commands.each_with_index do |command, index|
            invalidate_preflight(command, results[index], request_contexts[index])
          end
          @interaction_state.transition!('committed')
          log_event('batch_mutation_committed', commands.first, request_contexts.first,
                    host_operations: journal.started_count, members: commands.length)
        end

        # One abort path for refusal and host failure: the journal aborts
        # the single operation, so the previous valid state survives.
        def finish_aborted_batch(commands, request_contexts, journal, category:, reason:, event:, error: nil)
          journal.abort_if_open!
          @interaction_state.transition!('aborted')
          log_event("batch_mutation_#{event}", commands.first, request_contexts.first,
                    reason: reason, error: error)
          finish_with(
            build_outcome(commands.first, 'aborted', category: category, reason: reason,
                                                     request_context: request_contexts.first)
          )
        end

        # #471: one cohesive batch restore. A restorer that knows how to
        # re-select many targets (Host::SelectionRestore#restore_many)
        # keeps the WHOLE selection; a legacy callable restorer falls back
        # to per-member restores. View state only: a restore failure never
        # fails the committed batch.
        def restore_batch_selection(commands)
          targets = commands.map(&:semantic_target)
          if @selection_restorer.respond_to?(:restore_many)
            restored = @selection_restorer.restore_many(targets)
            @logger&.debug('batch_selection_restore_skipped') if restored.nil? || restored.empty?
            restored
          else
            commands.map { |command| restore_selection(command, nil) }
          end
        rescue StandardError => e
          @logger&.warn('batch_selection_restore_failed', error: e)
          nil
        end

        # First member whose exact semantic context no longer holds, with
        # its index — nil when the whole batch is still valid.
        def batch_stale_member(commands)
          commands.each_with_index do |command, index|
            return [command, index] unless command.context_still_valid?
          end
          nil
        end

        def batch_member_ref(command)
          command.semantic_target['furnitureInstanceRef'] ||
            command.semantic_target['furnitureInstanceId'] || 'miembro'
        end

        def restore_selection(command, result)
          restored = command.restore_selection(result)
          restored ||= if @selection_restorer.respond_to?(:restore)
                         @selection_restorer.restore(command.semantic_target)
                       elsif @selection_restorer.respond_to?(:call)
                         @selection_restorer.call(command.semantic_target)
                       end
          @logger&.debug('mutation_selection_restore_skipped') unless restored
        rescue StandardError => e
          @logger&.warn('mutation_selection_restore_failed', error: e)
        end

        # Post-commit state invalidation never fails the committed mutation;
        # worst case the tracker keeps the previous entry.
        def invalidate_preflight(command, result, request_context)
          return unless @preflight_tracker && command.manufacturing_affecting?

          if resolve_kind_of(result) == 'generic_preview'
            # A generic preview carries no manufacturing truth at all.
            @preflight_tracker.mark_unavailable_target!(command.semantic_target,
                                                        message_id: request_context[:message_id])
          else
            # #466: invalidation rides the semantic target (canonical key +
            # furniture-scoped alias) so the review stays coherent when the
            # mutation addressed a child occurrence.
            @preflight_tracker.invalidate_target!(command.semantic_target,
                                                  fingerprint: fingerprint_of(result),
                                                  catalog_revision: revision_of(result),
                                                  message_id: request_context[:message_id])
          end
        rescue StandardError => e
          @logger&.warn('mutation_preflight_invalidation_failed', error: e)
        end

        def late_response?(envelope, current_message_id)
          envelope.is_a?(Hash) &&
            envelope['inReplyToMessageId'].is_a?(String) &&
            !envelope['inReplyToMessageId'].empty? &&
            envelope['inReplyToMessageId'] != current_message_id
        end

        def pending_matches?(command, request_context)
          @pending && @pending[:command].equal?(command) &&
            @pending[:context][:message_id] == request_context[:message_id]
        end

        def duplicate_outcome(command)
          log_event('mutation_duplicate_submit', command, nil)
          MutationOutcome.new(outcome: 'cancelled', reason: 'duplicate_submit',
                              semantic_target: command.semantic_target)
                         .with_mutation_name(command.name)
        end

        def superseded_outcome(command)
          log_event('mutation_superseded_late_result', command, nil)
          MutationOutcome.new(outcome: 'stale', category: 'stale_conflict',
                              reason: 'superseded_by_newer_command',
                              semantic_target: command.semantic_target).with_mutation_name(command.name)
        end

        def build_outcome(command, name, category: nil, reason: nil, issues: [], result: nil,
                          request_context: {}, resolved: nil)
          MutationOutcome.new(
            outcome: name, category: category, reason: reason, issues: issues, result: result,
            resolve_kind: resolve_kind_of(resolved),
            degraded: DegradedState.for_mutation(name, category: category,
                                                       resolve_kind: resolve_kind_of(resolved)),
            semantic_target: command.semantic_target,
            correlation: {
              'messageId' => request_context[:message_id],
              'idempotencyKey' => request_context[:idempotency_key]
            }.compact,
            fingerprint: fingerprint_of(resolved),
            catalog_revision: revision_of(resolved)
          ).with_mutation_name(command.name)
        end

        def finish_with(outcome_value)
          record(outcome_value)
          outcome_value
        end

        # Clears the pending request and returns the machine to idle from a
        # terminal outcome state. The outcome stays available as
        # last_outcome for the dialog push.
        def record(outcome_value)
          @last_outcome = outcome_value
          @pending = nil
          @pending_request_context = nil
          @interaction_state.finish!
          outcome_value
        end

        def issues_of(error)
          error.respond_to?(:issues) ? error.issues.to_a : []
        end

        def resolve_kind_of(result)
          result.respond_to?(:resolve_kind) ? result.resolve_kind : 'authoring_resolve'
        end

        def fingerprint_of(result)
          result.respond_to?(:manufacturing_fingerprint) ? result.manufacturing_fingerprint : nil
        end

        def revision_of(result)
          result.respond_to?(:catalog_revision) ? result.catalog_revision : nil
        end

        def log_event(event, command, request_context, extra = {})
          @logger&.info(event, {
            mutation: command.name,
            correlation_id: request_context && request_context[:message_id],
            semantic_target: command.semantic_target,
            state: @interaction_state.state
          }.merge(extra))
        end
      end
    end
  end
end
