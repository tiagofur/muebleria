# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module RoomWalls
      # The size a wall really has in the model. The Scale and Flip tools
      # change the group's transformation, never the sizes stored on it.
      module Placement
        # Stretch along the wall line, across its thickness and in height.
        Scale = Struct.new(:along, :across, :up)
        PROBE_MM = 1000.0
        TOLERANCE = 1e-6

        module_function

        # [Scale, faceSide] of the wall as it stands; nil without a usable line.
        def read(group, local_start, local_end)
          return nil if Math.hypot(local_end[0] - local_start[0], local_end[1] - local_start[1]) < MIN_LENGTH_MM

          run, across, up = axes(group, local_start, local_end)
          # The thickness is measured square to the wall line.
          square = cross_product(run, across)
          factors = [norm(run), norm(square) / norm(run), norm(up)].map { |value| factor(value / PROBE_MM) }
          # Negative: the thickness stays on the right of the line, as drawn.
          [Scale.new(*factors), square[2].positive? ? 'right' : 'left']
        end

        # Untouched walls keep exactly the stored size.
        def resize(value, factor)
          unchanged?(factor) ? value.to_f : RoomWalls.round_mm(value.to_f * factor)
        end

        # The openings as they stand in the model.
        def openings(stored, scale)
          stored.map { |opening| stretch(opening, scale.along, scale.up) }
        end

        # An opening measured in the model → the sizes to store on the wall.
        def stored_opening(opening, scale)
          stretch(opening, 1.0 / scale.along, 1.0 / scale.up)
        end

        def point(group, local_mm, up_mm = 0)
          local = Geom::Point3d.new(*[*local_mm, up_mm].map { |value| RoomWalls.to_inches(value) })
          group.respond_to?(:transformation) ? local.transform(group.transformation) : local
        end

        def stretch(opening, along, height)
          return opening if unchanged?(along) && unchanged?(height)

          opening.merge(
            %w[offset_mm width_mm].to_h { |key| [key, opening[key].to_f * along] },
            %w[height_mm sill_mm].to_h { |key| [key, opening[key].to_f * height] }
          )
        end

        # PROBE_MM along the wall, across its thickness and up, as placed.
        def axes(group, local_start, local_end)
          ahead = RoomWalls.wall_axis(local_start, local_end).last.call(PROBE_MM)
          side = [local_start[0] + (ahead[1] - local_start[1]), local_start[1] - (ahead[0] - local_start[0])]
          origin = point(group, local_start)
          [point(group, ahead), point(group, side), point(group, local_start, PROBE_MM)].map do |target|
            [target.x - origin.x, target.y - origin.y, target.z - origin.z].map { |value| RoomWalls.to_mm(value) }
          end
        end

        def factor(value)
          unchanged?(value) ? 1.0 : value
        end

        def unchanged?(factor)
          (factor - 1.0).abs < TOLERANCE
        end

        def cross_product(one, other)
          [(one[1] * other[2]) - (one[2] * other[1]), (one[2] * other[0]) - (one[0] * other[2]),
           (one[0] * other[1]) - (one[1] * other[0])]
        end

        def norm(vector)
          Math.sqrt(vector.sum { |value| value**2 })
        end

        private_class_method :stretch, :axes, :factor, :unchanged?, :cross_product, :norm
      end
    end
  end
end
