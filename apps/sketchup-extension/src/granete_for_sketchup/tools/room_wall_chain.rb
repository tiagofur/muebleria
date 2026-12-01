# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Tools
      # #1669 PS-6 — the pure state of «Granete: dibujar muros»: a chain of
      # clicked plan points (mm), the thickness/height the next wall uses and
      # the VCB grammar. No SketchUp API here, so every rule is unit-tested;
      # RoomWallTool only adapts mouse/keyboard/view to it.
      #
      # VCB (mm): «largo», «largo;espesor» or «largo;espesor;alto». With a
      # chain started, the length places the next point along the current
      # mouse direction; «;espesor;alto» (empty length) only changes the
      # thickness/height of the next walls.
      class RoomWallChain
        CLOSE_TOLERANCE_MM = 10.0
        MIN_LENGTH_MM = 1.0

        Segment = Struct.new(:start_mm, :end_mm, :thickness_mm, :height_mm, :closes, keyword_init: true)
        VcbInput = Struct.new(:length_mm, :thickness_mm, :height_mm, keyword_init: true)

        attr_reader :points, :thickness_mm, :height_mm

        def initialize(thickness_mm:, height_mm:)
          @thickness_mm = thickness_mm.to_f
          @height_mm = height_mm.to_f
          @points = []
          @closed = false
        end

        def started?
          !@points.empty?
        end

        def closed?
          @closed
        end

        def last_point
          @points.last
        end

        # Adds a clicked point. Returns the Segment to build (nil for the
        # first point or a zero-length click). Clicking back on the first
        # point closes the room on it exactly.
        def add_point(point_mm)
          point = [point_mm[0].to_f, point_mm[1].to_f]
          if @points.empty?
            @points << point
            return nil
          end
          closes = @points.size >= 3 && distance(point, @points.first) <= CLOSE_TOLERANCE_MM
          point = @points.first.dup if closes
          return nil if distance(point, last_point) < MIN_LENGTH_MM

          segment = Segment.new(start_mm: last_point.dup, end_mm: point, thickness_mm: @thickness_mm,
                                height_mm: @height_mm, closes: closes)
          @points << point
          @closed = closes
          segment
        end

        # Undo the last point after a failed build (the wall was not created).
        def drop_last_point
          @points.pop
          @closed = false
        end

        # The point `length_mm` away from the last point toward `toward_mm`
        # (the mouse). Nil without a direction.
        def point_toward(toward_mm, length_mm)
          return nil unless started?

          dx = toward_mm[0] - last_point[0]
          dy = toward_mm[1] - last_point[1]
          norm = Math.hypot(dx, dy)
          return nil if norm < 1.0e-9

          [last_point[0] + (dx / norm * length_mm), last_point[1] + (dy / norm * length_mm)]
        end

        def apply_sizes(thickness_mm: nil, height_mm: nil)
          @thickness_mm = thickness_mm.to_f if thickness_mm
          @height_mm = height_mm.to_f if height_mm
        end

        # Parses the VCB text; nil when it is not a valid entry.
        def self.parse_vcb(text)
          fields = text.to_s.strip.split(';', -1).map(&:strip)
          return nil if fields.empty? || fields.size > 3

          values = fields.map { |field| field.empty? ? nil : parse_mm(field) }
          return nil if values.each_with_index.any? { |value, i| !fields[i].empty? && value.nil? }
          return nil if values.compact.empty?

          VcbInput.new(length_mm: values[0], thickness_mm: values[1], height_mm: values[2])
        end

        # «3000», «3000mm», «3,5» (decimal comma) → mm; positive only.
        def self.parse_mm(text)
          cleaned = text.downcase.delete_suffix('mm').strip.tr(',', '.')
          return nil unless cleaned.match?(/\A\d+(\.\d+)?\z/)

          value = cleaned.to_f
          value.positive? ? value : nil
        end

        private

        def distance(from, to)
          Math.hypot(from[0] - to[0], from[1] - to[1])
        end
      end
    end
  end
end
