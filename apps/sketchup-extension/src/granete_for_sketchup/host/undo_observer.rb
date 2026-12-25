# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Host
      # Reports Undo/Redo to the authoring memory (#1883). Unlike the position
      # observer it stays attached while the dialog is closed: an edit undone
      # there is still part of what gets synchronized later.
      class UndoObserver < (defined?(::Sketchup::ModelObserver) ? ::Sketchup::ModelObserver : Object)
        def initialize(memory:, on_change: nil, logger: nil)
          super() if defined?(::Sketchup::ModelObserver)
          @memory = memory
          @on_change = on_change
          @logger = logger
        end

        def rebind(model)
          return if @observed_model.equal?(model)

          detach
          @observed_model = model
          model.add_observer(self) if model.respond_to?(:add_observer)
        end

        def detach
          @observed_model.remove_observer(self) if @observed_model.respond_to?(:remove_observer)
          @observed_model = nil
        end

        def onTransactionCommit(model)
          @memory.host_committed(model)
        end

        def onTransactionUndo(model)
          report(model)
        end

        def onTransactionRedo(model)
          report(model)
        end

        private

        def report(model)
          @on_change&.call(model) if @memory.reverted_by_host(model).any?
        rescue StandardError => e
          @logger&.error('undo_observer_failed', error: e)
        end
      end
    end
  end
end
