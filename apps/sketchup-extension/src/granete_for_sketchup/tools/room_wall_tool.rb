# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Tools
      # #1669 PS-6 — «Granete: dibujar muros»: click-click straight walls on
      # the ground plane, chained, closing the room by clicking its first
      # point. The VCB takes «largo», «largo;espesor» or «largo;espesor;alto»
      # (mm). Each wall is ONE operation (one undo) that creates one native
      # wall group (RoomWalls); a failed build aborts the operation and the
      # chain forgets the point, so a failure never leaves half a wall.
      #
      # Walls go to the model's top level: they are site geometry, never
      # furniture, and never enter the managed manifest.
      # rubocop:disable-next SketchupSuggestions/ToolInvalidate
      class RoomWallTool
        KEY_ESCAPE = 27
        OPERATION_NAME = 'Granete: dibujar muro'
        VCB_LABEL = 'Largo; espesor; alto (mm)'
        PREVIEW_COLOR = [47, 99, 179].freeze
        STATUS = {
          first: 'Dibujar muros: hacé clic en el inicio del muro (la habitación queda a la izquierda del ' \
                 'trazo; dibujá en sentido antihorario).',
          next: 'Dibujar muros: clic o largo en mm para el siguiente muro. Clic en el primer punto cierra ' \
                'el ambiente; Enter o Esc termina.',
          closed: 'Ambiente cerrado. Hacé clic para empezar otro tramo o Esc para salir.',
          invalid: 'Escribí «largo», «largo;espesor» o «largo;espesor;alto» en mm (ej.: 3000;150;2600).',
          failed: 'No se pudo crear el muro: no se cambió nada. Probá de nuevo.'
        }.freeze

        attr_reader :chain, :walls_created, :hover_mm, :last_status

        def initialize(model:, input_point_factory: nil, id_generator: nil, logger: nil,
                       thickness_mm: RoomWalls::DEFAULT_THICKNESS_MM, height_mm: RoomWalls::DEFAULT_HEIGHT_MM)
          @model = model
          @logger = logger
          @id_generator = id_generator
          @chain = RoomWallChain.new(thickness_mm: thickness_mm, height_mm: height_mm)
          @walls_created = 0
          @hover_mm = nil
          @input_point = if input_point_factory
                           input_point_factory.call
                         elsif defined?(::Sketchup::InputPoint)
                           ::Sketchup::InputPoint.new
                         end
        end

        def activate
          status(:first)
          update_vcb
        end

        def deactivate(view)
          invalidate(view)
        end

        def resume(view)
          status(@chain.started? ? :next : :first)
          update_vcb
          invalidate(view)
        end

        def onMouseMove(_flags, x_pos, y_pos, view)
          @hover_mm = pick(view, x_pos, y_pos)
          invalidate(view)
        end

        def onLButtonDown(_flags, x_pos, y_pos, view)
          point = pick(view, x_pos, y_pos)
          commit_point(point) if point
          invalidate(view)
        end

        # rubocop:disable-next Naming/MethodName -- host Tool protocol name
        def enableVCB?
          true
        end

        # rubocop:disable-next Naming/PredicateMethod -- host Tool protocol name
        def onUserText(text, view)
          input = RoomWallChain.parse_vcb(text)
          unless input
            status(:invalid)
            return false
          end
          @chain.apply_sizes(thickness_mm: input.thickness_mm, height_mm: input.height_mm)
          if input.length_mm
            target = @hover_mm && @chain.point_toward(@hover_mm, input.length_mm)
            unless target
              status(:invalid)
              return false
            end
            commit_point(target)
          end
          update_vcb
          invalidate(view)
          true
        end

        # Enter finishes the current chain (the walls stay).
        def onReturn(view)
          finish_chain
          invalidate(view)
        end

        # Esc finishes the chain; a second Esc (nothing started) leaves the tool.
        def onKeyDown(key, _repeat, _flags, view)
          return unless key == KEY_ESCAPE

          onCancel(:escape, view)
        end

        def onCancel(_reason, view)
          if @chain.started?
            finish_chain
          elsif @model.respond_to?(:select_tool)
            @model.select_tool(nil)
          end
          invalidate(view)
        end

        # Adds a plan point (mm). Builds the wall when it completes a segment.
        def commit_point(point_mm)
          segment = @chain.add_point(point_mm)
          unless segment
            status(@chain.started? ? :next : :first)
            return nil
          end
          group = build_wall(segment)
          return nil unless group

          if @chain.closed?
            @chain = RoomWallChain.new(thickness_mm: @chain.thickness_mm, height_mm: @chain.height_mm)
            status(:closed)
          else
            status(:next)
          end
          group
        end

        # rubocop:disable-next Naming/MethodName
        def getExtents
          return nil unless defined?(::Geom::BoundingBox)

          box = ::Geom::BoundingBox.new
          preview_points.each { |point| box.add(point) if box.respond_to?(:add) }
          box
        end

        # Transient preview only (nothing enters the model): the chain so far
        # and the footprint of the wall under the cursor.
        def draw(view)
          return unless view.respond_to?(:draw) && @chain.started? && @hover_mm

          view.drawing_color = PREVIEW_COLOR if view.respond_to?(:drawing_color=)
          view.line_width = 2 if view.respond_to?(:line_width=)
          from = @chain.last_point
          return if Math.hypot(@hover_mm[0] - from[0], @hover_mm[1] - from[1]) < RoomWallChain::MIN_LENGTH_MM

          corners = RoomWalls.footprint_mm(from, @hover_mm, @chain.thickness_mm)
          outline = (corners + [corners.first]).map { |(x, y)| to_point(x, y) }
          view.draw(::GL_LINE_STRIP, outline) if defined?(::GL_LINE_STRIP)
        end

        private

        def build_wall(segment)
          @model.start_operation(OPERATION_NAME, true)
          space_id, space_name = if @id_generator
                                   RoomWalls.model_space(@model, id_generator: @id_generator)
                                 else
                                   RoomWalls.model_space(@model)
                                 end
          options = {
            start_mm: segment.start_mm, end_mm: segment.end_mm, thickness_mm: segment.thickness_mm,
            height_mm: segment.height_mm, space_id: space_id, space_name: space_name
          }
          options[:id_generator] = @id_generator if @id_generator
          # Walls go to the model ROOT (site geometry), even with a group open.
          root = @model.entities # rubocop:disable SketchupSuggestions/ModelEntities -- walls are root site geometry
          group = RoomWalls.create_wall(root, **options)
          @model.commit_operation
          @walls_created += 1
          group
        rescue StandardError => e
          @model.abort_operation
          @chain.drop_last_point
          @logger&.error('room_wall_build_failed', error: e)
          status(:failed)
          nil
        end

        def finish_chain
          @chain = RoomWallChain.new(thickness_mm: @chain.thickness_mm, height_mm: @chain.height_mm)
          @hover_mm = nil
          status(:first)
        end

        def pick(view, x_pos, y_pos)
          return nil unless @input_point && view

          @input_point.pick(view, x_pos, y_pos)
          return nil if @input_point.respond_to?(:valid?) && !@input_point.valid?

          position = @input_point.position
          [RoomWalls.round_mm(RoomWalls.to_mm(position.x)), RoomWalls.round_mm(RoomWalls.to_mm(position.y))]
        end

        def preview_points
          points = @chain.points.map { |(x, y)| to_point(x, y) }
          points << to_point(*@hover_mm) if @hover_mm
          points
        end

        def to_point(x_mm, y_mm)
          ::Geom::Point3d.new(RoomWalls.to_inches(x_mm), RoomWalls.to_inches(y_mm), 0)
        end

        def update_vcb
          return unless defined?(::Sketchup) && ::Sketchup.respond_to?(:vcb_label=)

          ::Sketchup.vcb_label = VCB_LABEL
        end

        def status(key)
          sizes = " (espesor #{@chain.thickness_mm.round} mm, alto #{@chain.height_mm.round} mm)"
          @last_status = STATUS.fetch(key) + (%i[first next].include?(key) ? sizes : '')
          ::Sketchup.status_text = @last_status if defined?(::Sketchup) && ::Sketchup.respond_to?(:status_text=)
        end

        def invalidate(view)
          view.invalidate if view.respond_to?(:invalidate)
        end
      end
    end
  end
end
