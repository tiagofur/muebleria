# frozen_string_literal: true

require 'json'

module Granete
  module SketchUpExtension
    module RoomWalls
      # #1674 PS-11 (ADR-0011) — windows, doors and passes in a wall drawn
      # with «Granete: dibujar muros». An opening belongs to its wall: it is
      # stored on the wall group's `granete_room` dictionary (JSON list) with
      # a stable id generated at creation, an offset along the wall FROM ITS
      # START (rigid under the group's transformation) and its width, height
      # and sill. Openings are site data: never furniture, never manifest.
      #
      # The wall's geometry is rebuilt from solid blocks around the openings
      # (between them full height, below each sill, above each head), each a
      # sub-group — no boolean cutting of host geometry.
      module Openings
        KEY = 'openings_json'
        KINDS = %w[window door pass].freeze
        # kind → [width, height, sill] mm (the plan scene uses the same heights/sills).
        DEFAULTS = {
          'window' => [1200.0, 1200.0, 900.0],
          'door' => [900.0, 2100.0, 0.0],
          'pass' => [900.0, 900.0, 1050.0]
        }.freeze
        LABELS = { 'window' => 'ventana', 'door' => 'puerta', 'pass' => 'pasaje' }.freeze
        TOLERANCE_MM = 0.5

        # An opening does not fit its wall; nothing was changed.
        class DoesNotFitError < StandardError; end

        module_function

        def read(group)
          raw = group.get_attribute(DICTIONARY, KEY)
          return [] unless raw.is_a?(String) && !raw.empty?

          list = JSON.parse(raw)
          list.is_a?(Array) ? list.grep(Hash) : []
        rescue JSON::ParserError
          []
        end

        def write(group, openings)
          group.set_attribute(DICTIONARY, KEY, JSON.generate(openings))
        end

        # Distance (mm) of a world plan point along the wall from its start.
        def offset_on_wall(wall, point_mm)
          dx = wall.end_mm[0] - wall.start_mm[0]
          dy = wall.end_mm[1] - wall.start_mm[1]
          length = Math.hypot(dx, dy)
          return 0.0 if length < MIN_LENGTH_MM

          (((point_mm[0] - wall.start_mm[0]) * dx) + ((point_mm[1] - wall.start_mm[1]) * dy)) / length
        end

        def wall_length(wall)
          Math.hypot(wall.end_mm[0] - wall.start_mm[0], wall.end_mm[1] - wall.start_mm[1])
        end

        # The opening centred on `center_mm` along the wall (clamped inside
        # it). Raises DoesNotFitError when it cannot fit or overlaps another
        # opening — before anything is written.
        def plan(wall, existing, kind:, center_mm:, width_mm:, height_mm:, sill_mm:, id:)
          raise ArgumentError, "tipo de vano desconocido: #{kind}" unless KINDS.include?(kind)

          length = validate_fit!(wall, width_mm, height_mm, sill_mm)
          offset = (center_mm - (width_mm / 2.0)).clamp(0.0, [length - width_mm, 0.0].max)
          overlap = existing.find do |other|
            offset < other['offset_mm'] + other['width_mm'] - TOLERANCE_MM &&
              other['offset_mm'] < offset + width_mm - TOLERANCE_MM
          end
          raise DoesNotFitError, "el vano se superpone con otro (#{LABELS[overlap['kind']]})" if overlap

          {
            'opening_id' => id, 'kind' => kind, 'offset_mm' => round_mm(offset),
            'width_mm' => width_mm.to_f, 'height_mm' => height_mm.to_f, 'sill_mm' => sill_mm.to_f
          }
        end

        # The sizes fit the wall; returns its length.
        def validate_fit!(wall, width_mm, height_mm, sill_mm)
          unless width_mm.to_f.positive? && height_mm.to_f.positive? && sill_mm.to_f >= 0
            raise DoesNotFitError, 'el ancho y el alto del vano deben ser mayores que 0'
          end

          length = wall_length(wall)
          raise DoesNotFitError, 'el vano es más ancho que el muro' if width_mm > length + TOLERANCE_MM
          if sill_mm + height_mm > wall.height_mm + TOLERANCE_MM
            raise DoesNotFitError, 'el vano es más alto que el muro (antepecho + alto)'
          end

          length
        end

        # Solid blocks [from, to, bottom, top] (mm along the wall / height)
        # that make the wall around its openings.
        def blocks(length, height, openings)
          cursor = 0.0
          out = []
          openings.sort_by { |o| o['offset_mm'] }.each do |o|
            from = o['offset_mm'].to_f
            to = from + o['width_mm'].to_f
            out << [cursor, from, 0.0, height] if from > cursor + TOLERANCE_MM
            out << [from, to, 0.0, o['sill_mm'].to_f] if o['sill_mm'].to_f > TOLERANCE_MM
            head = o['sill_mm'].to_f + o['height_mm'].to_f
            out << [from, to, head, height] if head < height - TOLERANCE_MM
            cursor = to
          end
          out << [cursor, length, 0.0, height] if length > cursor + TOLERANCE_MM
          out
        end

        # Adds an opening to a wall group at the world plan point the user
        # clicked (call inside an operation). Plans first — a misfit raises
        # before the dictionary or the geometry changes.
        def add(group, point_mm:, kind:, width_mm:, height_mm:, sill_mm:, id_generator: -> { RoomWalls.generate_id })
          wall = RoomWalls.read_wall(group)
          raise DoesNotFitError, 'el muro no tiene datos de Granete válidos' unless wall

          opening = plan(wall, wall.openings, kind: kind, center_mm: offset_on_wall(wall, point_mm),
                                              width_mm: width_mm.to_f, height_mm: height_mm.to_f, sill_mm: sill_mm.to_f,
                                              id: id_generator.call)
          write(group, read(group) + [Placement.stored_opening(opening, wall.scale)])
          RoomWalls.rebuild_geometry(group)
          opening
        end

        def contract(wall_id, opening)
          {
            'openingId' => opening['opening_id'], 'wallId' => wall_id, 'kind' => opening['kind'],
            'offsetMm' => round_mm(opening['offset_mm']), 'widthMm' => round_mm(opening['width_mm']),
            'heightMm' => round_mm(opening['height_mm']), 'sillMm' => round_mm(opening['sill_mm'])
          }
        end

        def round_mm(value)
          RoomWalls.round_mm(value)
        end
      end
    end
  end
end
