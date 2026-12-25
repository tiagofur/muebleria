# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Tools
      # #467 / SU-AUTH-1: constrained viewport gesture for moving a movable
      # internal component. The drag is locked to the AUTHORING AXIS the
      # engine published with the occurrence's capability
      # (authoringCapability {movable, axis}) — never a client-side axis
      # decision. The preview is drawn with the 2D view API as PURE viewport
      # pixels, and a click submits the same semantic move intent the
      # inspector's precise-mm path uses — Granete re-resolves and the #498
      # coordinator rebuilds atomically. The tool itself never mutates
      # entities, definitions or metadata.
      #
      # SketchUp lengths are inches: every Geom computation here converts to
      # millimeters before leaving the tool.
      # rubocop:disable SketchupSuggestions/ToolInvalidate
      class InternalComponentMoveTool
        MM_PER_INCH = 25.4
        COLOR_PREVIEW = [77, 67, 193].freeze   # --brand-500 (dialog tokens)
        COLOR_GHOST = [90, 110, 114].freeze    # --neutral-700
        LINE_WIDTH = 2
        LABEL_SIZE = 14
        # 1 - cos² between the cursor ray and the axis (about 0.06°).
        MIN_AXIS_SPREAD = 1e-6

        STATUS_HINT = 'Arrastrá para mover a lo largo del eje de autoría; clic confirma, Esc cancela.'
        # Explicit axis mapping: the committed semantic intent modifies
        # EXACTLY the assembly axis Granete published — never a guess from
        # slot, name or geometry.
        AXIS_VECTORS = {
          'x' => [1, 0, 0], 'y' => [0, 1, 0], 'z' => [0, 0, 1]
        }.freeze
        AXIS_INDEX = { 'x' => 0, 'y' => 1, 'z' => 2 }.freeze

        def initialize(furniture:, child:, base_translation_mm:, authoring_axis:,
                       logger: nil, &on_commit)
          unless AXIS_INDEX.key?(authoring_axis)
            raise ArgumentError,
                  "eje de autoría no soportado: #{authoring_axis.inspect}"
          end

          @furniture = furniture
          @child = child
          @base_translation_mm = base_translation_mm
          @axis_letter = authoring_axis
          @axis_index = AXIS_INDEX.fetch(authoring_axis)
          @authoring_axis = AXIS_VECTORS.fetch(authoring_axis)
          @logger = logger
          @on_commit = on_commit
          @delta_mm = 0.0
          @committed = false
        end

        def activate
          Sketchup.status_text = STATUS_HINT if defined?(Sketchup) && Sketchup.respond_to?(:status_text=)
        end

        def deactivate(view)
          view.invalidate if view.respond_to?(:invalidate)
        end

        def draw(view)
          return unless view.respond_to?(:draw)

          corners = child_corners
          return if corners.empty?

          draw_box_wireframe(view, corners, COLOR_GHOST)
          return if @delta_mm.abs < 0.01

          preview = moved_corners(corners)
          draw_box_wireframe(view, preview, COLOR_PREVIEW)
          draw_delta_label(view, preview) if view.respond_to?(:draw_text)
        end

        # Keeps the preview visible when the camera frustum excludes it.
        # rubocop:disable Naming/MethodName
        def getExtents
          extents = Geom::BoundingBox.new
          corners = child_corners
          (corners + moved_corners(corners)).each { |corner| extents.add(corner) if extents.respond_to?(:add) }
          extents
        end

        # rubocop:disable Naming/MethodParameterName
        def onMouseMove(_flags, x, y, view)
          @delta_mm = delta_mm_at(x, y, view)
          view.invalidate if view.respond_to?(:invalidate)
        end

        # SketchUp Tool API: returning true consumes the click.
        # rubocop:disable Naming/PredicateMethod
        def onLButtonDown(_flags, x, y, view)
          @delta_mm = delta_mm_at(x, y, view)
          commit
          view.invalidate if view.respond_to?(:invalidate)
          true
        end
        # rubocop:enable Naming/PredicateMethod, Naming/MethodParameterName, Naming/MethodName

        def onCancel(_reason, view)
          @committed = true
          view.model.select_tool(nil) if view.respond_to?(:model)
          view.invalidate if view.respond_to?(:invalidate)
        end

        private

        def commit
          return if @committed

          @committed = true
          translation = @base_translation_mm.dup
          translation[@axis_index] = (@base_translation_mm[@axis_index] + @delta_mm).round(1)
          model = @furniture.respond_to?(:model) ? @furniture.model : nil
          model.select_tool(nil) if model.respond_to?(:select_tool)
          @on_commit.call(translation)
        rescue StandardError => e
          @logger&.error('component_viewport_move_commit_failed', error: e)
        end

        # Signed movement along the authoring axis: the point of the axis line
        # closest to the cursor ray. In 3D the two lines practically never
        # cross, so an intersection would leave the component where it was.
        # Looking straight along the axis there is no answer: keep the last.
        def delta_mm_at(screen_x, screen_y, view)
          ray = view.pickray(screen_x, screen_y)
          return @delta_mm unless ray.is_a?(Array) && ray.length == 2 && axis_anchor

          eye, sight = ray.map { |element| coordinates(element) }
          axis = axis_direction
          to_axis = axis_anchor.zip(eye).map { |anchor, origin| anchor - origin }
          sight_square = dot(sight, sight)
          along = dot(axis, sight)
          spread = 1.0 - ((along**2) / sight_square)
          return @delta_mm if spread < MIN_AXIS_SPREAD

          (((along * dot(sight, to_axis) / sight_square) - dot(axis, to_axis)) / spread) * MM_PER_INCH
        rescue StandardError => e
          @logger&.warn('component_viewport_move_pick_failed', error: e)
          @delta_mm
        end

        # World center of the component.
        def axis_anchor
          @axis_anchor ||= begin
            corners = child_corners.map { |corner| coordinates(corner) }
            corners.empty? ? nil : corners.transpose.map { |values| values.sum / values.length }
          end
        end

        # The constrained authoring axis in world space (unit): the
        # furniture's world transform applied to the ENGINE-PUBLISHED
        # assembly axis of the occurrence's authoring capability.
        # Plain numbers on purpose: Vector3d#* is the CROSS product in the
        # real host and refuses a number.
        def axis_direction
          @axis_direction ||= begin
            axis = coordinates(Geom::Vector3d.new(*@authoring_axis).transform(furniture_transform))
            length = Math.sqrt(dot(axis, axis))
            axis.map { |value| value / length }
          end
        end

        def coordinates(element)
          [element.x.to_f, element.y.to_f, element.z.to_f]
        end

        def dot(left, right)
          left.zip(right).sum { |one, other| one * other }
        end

        def furniture_transform
          @furniture.respond_to?(:transformation) ? @furniture.transformation : Geom::Transformation.new
        end

        # The eight WORLD corners of the component. Its bounds live in the
        # furniture's own frame (Drawingelement#bounds is parent-relative).
        # Indices 0–3 form the min-Z face and 4–7 the max-Z face.
        def child_corners
          return [] unless @child.respond_to?(:bounds)

          bounds = @child.bounds
          return [] if bounds.respond_to?(:valid?) && !bounds.valid?

          transform = furniture_transform
          [bounds.min.z, bounds.max.z].product([bounds.min.y, bounds.max.y], [bounds.min.x, bounds.max.x])
                                      .map { |z, y, x| Geom::Point3d.new(x, y, z).transform(transform) }
        end

        def moved_corners(corners)
          offset = axis_direction.map { |value| value * @delta_mm / MM_PER_INCH }
          translation = Geom::Transformation.translation(Geom::Vector3d.new(*offset))
          corners.map { |corner| corner.transform(translation) }
        end

        def draw_box_wireframe(view, corners, rgb)
          edges = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4],
                   [0, 4], [1, 5], [2, 6], [3, 7]]
          view.drawing_color = color_for(view, rgb)
          view.line_width = LINE_WIDTH
          view.line_stipple = ''
          view.draw(GL_LINES, edges.flatten.map { |index| corners[index] })
        rescue StandardError => e
          @logger&.warn('component_viewport_move_draw_failed', error: e)
        end

        def draw_delta_label(view, corners)
          axis_value_mm = @base_translation_mm[@axis_index] + @delta_mm
          view.draw_text(ScreenLabel.point(view, corners[6]),
                         "#{@axis_letter.upcase} #{format('%.1f', axis_value_mm)} mm",
                         size: LABEL_SIZE, color: color_for(view, COLOR_PREVIEW), bold: true)
        rescue StandardError => e
          @logger&.warn('component_viewport_move_label_failed', error: e)
        end

        def color_for(view, rgb)
          return rgb unless view.respond_to?(:drawing_color=)

          ::Sketchup::Color.new(rgb[0], rgb[1], rgb[2])
        end
      end
    end
  end
end
# rubocop:enable SketchupSuggestions/ToolInvalidate
