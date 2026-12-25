# frozen_string_literal: true

require 'json'

module Granete
  module SketchUpExtension
    module Library
      # The hardware half of AuthoringEdits.
      module AuthoringHardwareEdits
        module_function

        # Hardware follows its host: a removed occurrence takes its own
        # placements with it, an added one gets the ones its reusable part
        # declares.
        def compose(base, edited, boards_by_definition, overrides)
          by_host = base.placements.group_by { |placement| placement['hostComponentInstanceId'] }
          edited_ids = edited.keys.flat_map { |id| boards_by_definition[id].to_a.map(&:component_instance_id) }
          placements = by_host.except(*edited_ids).values.flatten
          edited.each do |definition_id, occurrences|
            template = boards_by_definition[definition_id].to_a.first&.component_instance_id
            occurrences.each do |entry|
              id = entry['componentInstanceId']
              placements += edited_ids.include?(id) ? by_host[id].to_a : rehost(by_host[template].to_a, template, id)
            end
          end
          placements.map { |placement| placement.merge(overrides[placement['hardwarePlacementId']].to_h) }
        end

        def rehost(placements, from, to)
          placements.map do |placement|
            suffix = placement['hardwarePlacementId'].delete_prefix("#{from}-")
            placement.merge('hardwarePlacementId' => "#{to}-#{suffix}", 'hostComponentInstanceId' => to)
          end
        end
      end

      # #1861 — what the designer edited INSIDE one furniture, and nothing
      # else: positions/occurrences of movable internals and overrides of
      # manual hardware placements. The furniture keeps this set in its
      # metadata; every resolve starts from the server's fresh expansion of
      # the definition and applies the set on top, so an edit never erases a
      # previous one and unedited geometry is always re-resolved.
      #
      #   { 'components' => { componentDefinitionId =>
      #       [{ 'componentInstanceId' => id, 'positionMm' => [nil, nil, 520.0] }] },
      #     'hardware' => { hardwarePlacementId =>
      #       { 'catalogHardwareId' => id, 'offsetMm' => [x, y] } } }
      #
      # A nil coordinate follows the definition (it was not edited). Pure
      # data: no host access, no geometry rules, no manufacturing decisions.
      module AuthoringEdits # rubocop:disable Metrics/ModuleLength -- one cohesive edit set
        METADATA_KEY = 'authoringEdits'
        COUNT_BINDING_KINDS = %w[componentQuantity componentCondition].freeze
        POSITION_TOLERANCE_MM = 0.05
        AXIS_INDEX = { 'x' => 0, 'y' => 1, 'z' => 2 }.freeze

        # occurrences/placements: the request's full sets. edits: the set
        # reconciled with the current occurrence counts (what to persist once
        # the server accepts).
        Composition = Struct.new(:components, :hardware_placements, :edits, keyword_init: true)

        module_function

        def empty
          { 'components' => {}, 'hardware' => {} }
        end

        def normalize(raw)
          return empty unless raw.is_a?(Hash)

          copy = JSON.parse(JSON.generate(raw))
          { 'components' => copy['components'].is_a?(Hash) ? copy['components'] : {},
            'hardware' => copy['hardware'].is_a?(Hash) ? copy['hardware'] : {} }
        end

        def empty?(edits)
          edits.nil? || (edits['components'].to_h.empty? && edits['hardware'].to_h.empty?)
        end

        # reconcile: false is for the mutation that is itself changing the
        # count: its base still carries the previous quantity.
        def compose(base, edits, definition, reconcile: true)
          boards_by_definition = base.boards.group_by(&:component_definition_id)
          edited = edits['components'].each_with_object({}) do |(definition_id, occurrences), acc|
            boards = boards_by_definition[definition_id].to_a
            acc[definition_id] = if reconcile
                                   reconcile_count(definition, definition_id, occurrences, boards)
                                 else
                                   occurrences
                                 end
          end
          components = base.boards.reject { |board| edited.key?(board.component_definition_id) }
                           .map { |board| occurrence(board.component_instance_id, board, nil) }
          edited.each do |definition_id, occurrences|
            boards = boards_by_definition[definition_id].to_a
            next if boards.empty?

            components.concat(occurrences.map do |entry|
              occurrence(entry['componentInstanceId'], boards.first, transform_for(entry, boards))
            end)
          end
          Composition.new(
            components: components,
            hardware_placements: AuthoringHardwareEdits.compose(base, edited, boards_by_definition, edits['hardware']),
            edits: { 'components' => edited, 'hardware' => edits['hardware'] }
          )
        end

        # The edits after moving/adding/removing one occurrence. Its siblings
        # (same reusable part) are pinned where they are now: the server hands
        # default slots by ID order, so an unpinned sibling would jump.
        def with_component_mutation(base, edits, definition, target_id, mutation, translation, new_id)
          composition = compose(base, edits, definition)
          target = composition.components.find { |entry| entry['componentInstanceId'] == target_id }
          return nil if target.nil?

          definition_id = target['componentDefinitionId']
          boards = base.boards.select { |board| board.component_definition_id == definition_id }
          siblings = composition.components.select { |entry| entry['componentDefinitionId'] == definition_id }
          occurrences = siblings.map { |entry| pinned(entry, boards) }
          case mutation
          when 'move_component'
            occurrences.find { |entry| entry['componentInstanceId'] == target_id }['positionMm'] =
              edited_position(translation, boards.first)
          when 'remove_component'
            occurrences.reject! { |entry| entry['componentInstanceId'] == target_id }
          else
            occurrences << { 'componentInstanceId' => new_id,
                             'positionMm' => edited_position(translation, boards.first) }
          end
          composition.edits.merge(
            'components' => composition.edits['components'].merge(definition_id => occurrences)
          )
        end

        # Not SecureRandom: OpenSSL can freeze SketchUp on Windows.
        def generate_occurrence_id
          "ci-#{Random.new(Random.new_seed).bytes(8).unpack1('H*')}"
        end

        # Tri-state write into the furniture metadata: nil preserves what is
        # stored, an empty set clears it, any other set replaces it.
        def write_to(payload, edits)
          return if edits.nil?
          return payload.delete(METADATA_KEY) if empty?(edits)

          payload[METADATA_KEY] = edits
        end

        def with_hardware_override(edits, placement_id, override)
          current = edits['hardware'][placement_id].to_h
          edits.merge('hardware' => edits['hardware'].merge(placement_id => current.merge(override)))
        end

        # The server may settle another identity for a proposed occurrence;
        # the persisted set always carries the ACCEPTED one.
        def rename_occurrence(edits, from, to)
          components = edits['components'].transform_values do |occurrences|
            occurrences.map do |entry|
              entry['componentInstanceId'] == from ? entry.merge('componentInstanceId' => to) : entry
            end
          end
          edits.merge('components' => components)
        end

        def occurrence(instance_id, board, transform)
          entry = { 'componentInstanceId' => instance_id,
                    'componentDefinitionId' => board.component_definition_id }
          entry['role'] = board.role if board.role
          entry['transform'] = transform if transform
          entry
        end

        def transform_for(entry, boards)
          position = entry['positionMm']
          return nil unless position.is_a?(Array) && position.length == 3

          own = boards.find { |board| board.component_instance_id == entry['componentInstanceId'] } || boards.first
          translation = position.each_with_index.map do |value, index|
            (value.nil? ? own.translation[index] : value).to_f
          end
          { 'frame' => 'assembly', 'translationMm' => translation }
        end

        # Where the occurrence is now: its edited position, else the fresh
        # default pose. Only the published authoring axis is pinned.
        def pinned(component, boards)
          id = component['componentInstanceId']
          current = component.dig('transform', 'translationMm')
          current ||= boards.find { |board| board.component_instance_id == id }&.translation
          entry = { 'componentInstanceId' => id }
          entry['positionMm'] = edited_position(current, boards.first) if current
          entry
        end

        def edited_position(translation, board)
          axis = AXIS_INDEX[board.authoring_axis]
          translation.each_with_index.map do |value, index|
            follows = index != axis && board.translation &&
                      (value.to_f - board.translation[index].to_f).abs <= POSITION_TOLERANCE_MM
            follows ? nil : value.to_f
          end
        end

        # A quantity parameter owns the count (the server cross-validates
        # both): growing it appends unpositioned occurrences, shrinking it
        # drops unpositioned ones first and then the newest. Without such a
        # parameter the edited set IS the count.
        def reconcile_count(definition, definition_id, occurrences, boards)
          entries = occurrences.map(&:dup)
          return entries unless count_bound?(definition, definition_id)

          while entries.length > boards.length
            index = entries.rindex { |entry| entry['positionMm'].nil? } || (entries.length - 1)
            entries.delete_at(index)
          end
          free_ids = boards.map(&:component_instance_id) - entries.map { |entry| entry['componentInstanceId'] }
          while entries.length < boards.length
            entries << { 'componentInstanceId' => free_ids.shift || generate_occurrence_id }
          end
          entries
        end

        def count_bound?(definition, definition_id)
          Array(definition.is_a?(Hash) ? definition['parameters'] : nil).any? do |parameter|
            binding = parameter.is_a?(Hash) ? parameter['binding'] : nil
            binding.is_a?(Hash) && COUNT_BINDING_KINDS.include?(binding['kind']) &&
              "mod-#{binding['componentId']}" == definition_id
          end
        end
      end
    end
  end
end
