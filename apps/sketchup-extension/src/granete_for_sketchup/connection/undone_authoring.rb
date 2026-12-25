# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Connection
      # #1883 — what this session last confirmed with the server, per model,
      # design and furniture, and which furniture SketchUp's Undo/Redo took
      # away from it.
      #
      # Undo restores the furniture's metadata as it was: a synchronized edit
      # comes back undone and unmarked, or its `authoringDirty` mark comes back
      # to life. The file alone cannot tell that from a stale file, so the
      # memory lives outside the model, where Undo cannot rewrite it. It never
      # writes to the model: that would drop the pending Redo.
      class UndoneAuthoring
        # Server states kept per furniture, to restore the lineage they had.
        HISTORY_LIMIT = 50

        def initialize(binding_store_factory:, metadata_store_factory:)
          @binding_store_factory = binding_store_factory
          @metadata_store_factory = metadata_store_factory
          @models = {}.compare_by_identity
          @redoable = {}.compare_by_identity
        end

        # Another document took this model's place (Windows reuses the object).
        def forget(model)
          @models.delete(model)
          @redoable.delete(model)
        end

        # A new operation: SketchUp already dropped the Redo.
        def host_committed(model)
          @redoable.delete(model)
        end

        # Clearing the mark writes to the model and would drop the Redo.
        def keep_mark?(model, design_id, furniture_instance_id, metadata)
          @redoable.key?(model) && undone?(model, design_id, furniture_instance_id, metadata)
        end

        # Furniture drawn exactly as the server holds it is confirmed.
        def observe(model, design_id, items, local_by_id)
          items.each do |item|
            entries = local_by_id.fetch(item.furniture_instance_id, [])
            next unless entries.length == 1 && agrees?(item, entries.first[:metadata])

            confirm(memory(model, design_id), item, entries.first[:metadata])
          end
        end

        # SketchUp just undid or redid something. Answers the furniture whose
        # state with respect to the design changed.
        def reverted_by_host(model)
          design_id = @binding_store_factory.call(model).read&.design_id
          return [] unless design_id

          @redoable[model] = true
          memory = memory(model, design_id)
          before = memory[:marks].dup
          local = ProjectFurniture::ManagedFurniture.index(model, @metadata_store_factory.call(model))
          local[:by_id].each { |id, entries| mark(memory, id, entries.first[:metadata]) if entries.length == 1 }
          (before.keys | memory[:marks].keys).reject { |id| before[id] == memory[:marks][id] }
        end

        # nil      — Undo/Redo has no say: rule C of #810 stands;
        # :settled — the design already holds what is drawn;
        # :send    — undone here, and nobody else touched it: the drawing wins;
        # :conflict — another computer changed it meanwhile: never overwrite.
        def verdict(model, design_id, item, metadata)
          return nil unless item && undone?(model, design_id, item.furniture_instance_id, metadata)
          return :settled if agrees?(item, metadata)

          same_state?(item, memory(model, design_id)[:confirmed][item.furniture_instance_id].last) ? :send : :conflict
        end

        # A later edit changes the metadata and is a new statement by itself.
        def undone?(model, design_id, furniture_instance_id, metadata)
          mark = memory(model, design_id)[:marks][furniture_instance_id]
          !mark.nil? && mark == fingerprint(metadata)
        end

        # The material lineage the server held for this same drawing.
        def restored_modes(model, design_id, furniture_instance_id, metadata)
          known = memory(model, design_id)[:confirmed][furniture_instance_id] || []
          known.reverse.find { |item| agrees?(item, metadata) }&.material_choice_modes
        end

        private

        def memory(model, design_id)
          designs = (@models[model] ||= {})
          designs[design_id] ||= { confirmed: {}, marks: {} }
        end

        def confirm(memory, item, metadata)
          id = item.furniture_instance_id
          known = (memory[:confirmed][id] ||= [])
          known.reject! { |state| same_state?(state, item) }
          known << item.dup
          known.shift if known.length > HISTORY_LIMIT
          # A mark revived by Undo stays in the file: keep neutralizing it.
          memory[:marks].delete(id) unless metadata['authoringDirty'] == true
        end

        def mark(memory, furniture_instance_id, metadata)
          confirmed = memory[:confirmed][furniture_instance_id]&.last
          return unless confirmed

          if agrees?(confirmed, metadata) && metadata['authoringDirty'] != true
            memory[:marks].delete(furniture_instance_id)
          else
            memory[:marks][furniture_instance_id] = fingerprint(metadata)
          end
        end

        def fingerprint(metadata)
          [metadata['intent'], metadata[Library::AuthoringEdits::METADATA_KEY], metadata['authoringDirty'] == true]
        end

        # Would sending this drawing change nothing of what the server holds?
        def agrees?(item, metadata)
          intent = metadata['intent'].is_a?(Hash) ? metadata['intent'] : {}
          drawn = ProjectFurniture::WorkingCopyMerger.apply_authoring_intent!(item.dup, intent)
          ProjectFurniture::InnerEditsContract.apply_local!(
            drawn, ProjectFurniture::InnerEditsContract.from_metadata(metadata), intent, authoring_dirty: true
          )
          DesignSync::ItemsEquivalence.same_authoring?(item, drawn)
        end

        def same_state?(one, other)
          DesignSync::ItemsEquivalence.same_authoring?(one, other) &&
            (one.material_choice_modes || {}) == (other.material_choice_modes || {})
        end
      end
    end
  end
end
