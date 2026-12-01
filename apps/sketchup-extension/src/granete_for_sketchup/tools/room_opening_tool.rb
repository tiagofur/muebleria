# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Tools
      # #1674 PS-11 — «Granete: agregar ventana / puerta / pasaje»: click on
      # a wall drawn with «Granete: dibujar muros» and the opening is centred
      # on the click (kept inside the wall). The VCB takes «ancho»,
      # «ancho;alto» or «ancho;alto;antepecho» (mm) for the next openings.
      # Each opening is ONE operation (one undo); a misfit or failure aborts
      # and the wall stays exactly as it was.
      class RoomOpeningTool
        KEY_ESCAPE = 27
        OPERATION_NAME = 'Granete: agregar vano'
        VCB_LABEL = 'Ancho; alto; antepecho (mm)'

        attr_reader :kind, :width_mm, :height_mm, :sill_mm, :last_status, :openings_created

        def initialize(model:, kind:, pick_helper_factory: nil, input_point_factory: nil, id_generator: nil,
                       logger: nil)
          raise ArgumentError, "tipo de vano desconocido: #{kind}" unless RoomWalls::Openings::KINDS.include?(kind)

          @model = model
          @kind = kind
          @width_mm, @height_mm, @sill_mm = RoomWalls::Openings::DEFAULTS.fetch(kind)
          @pick_helper_factory = pick_helper_factory
          @id_generator = id_generator
          @logger = logger
          @openings_created = 0
          @input_point = if input_point_factory
                           input_point_factory.call
                         elsif defined?(::Sketchup::InputPoint)
                           ::Sketchup::InputPoint.new
                         end
        end

        def label
          RoomWalls::Openings::LABELS.fetch(@kind)
        end

        def activate
          status("Agregar #{label}: hacé clic sobre un muro de Granete.")
          ::Sketchup.vcb_label = VCB_LABEL if defined?(::Sketchup) && ::Sketchup.respond_to?(:vcb_label=)
        end

        def onLButtonDown(_flags, x_pos, y_pos, view)
          wall = pick_wall(view, x_pos, y_pos)
          point = pick_point(view, x_pos, y_pos)
          unless wall && point
            status("Agregar #{label}: hacé clic sobre un muro dibujado con «Granete: dibujar muros».")
            return
          end
          add_to(wall, point)
          view.invalidate if view.respond_to?(:invalidate)
        end

        # Adds the opening to `wall_group` at the world plan point (mm).
        def add_to(wall_group, point_mm)
          @model.start_operation(OPERATION_NAME, true)
          options = { point_mm: point_mm, kind: @kind, width_mm: @width_mm, height_mm: @height_mm, sill_mm: @sill_mm }
          options[:id_generator] = @id_generator if @id_generator
          opening = RoomWalls::Openings.add(wall_group, **options)
          @model.commit_operation
          @openings_created += 1
          added = @kind == 'pass' ? 'agregado' : 'agregada'
          status("#{label.capitalize} #{added}. Clic en otro muro para seguir o Esc para salir.")
          opening
        rescue RoomWalls::Openings::DoesNotFitError => e
          @model.abort_operation
          status("No se agregó el vano: #{e.message}. No se cambió nada.")
          nil
        rescue StandardError => e
          @model.abort_operation
          @logger&.error('room_opening_failed', error: e)
          status('No se pudo agregar el vano: no se cambió nada. Probá de nuevo.')
          nil
        end

        # rubocop:disable-next Naming/MethodName -- host Tool protocol name
        def enableVCB?
          true
        end

        # rubocop:disable-next Naming/PredicateMethod -- host Tool protocol name
        def onUserText(text, _view)
          input = RoomWallChain.parse_vcb(text)
          unless input
            status('Escribí «ancho», «ancho;alto» o «ancho;alto;antepecho» en mm (ej.: 1200;1200;900).')
            return false
          end
          @width_mm = input.length_mm if input.length_mm
          @height_mm = input.thickness_mm if input.thickness_mm
          @sill_mm = input.height_mm if input.height_mm
          status("#{label.capitalize}: #{@width_mm.round} × #{@height_mm.round} mm, antepecho #{@sill_mm.round} mm. " \
                 'Hacé clic sobre un muro.')
          true
        end

        def onKeyDown(key, _repeat, _flags, view)
          onCancel(:escape, view) if key == KEY_ESCAPE
        end

        def onCancel(_reason, _view)
          @model.select_tool(nil) if @model.respond_to?(:select_tool)
        end

        private

        def pick_wall(view, x_pos, y_pos)
          helper = @pick_helper_factory ? @pick_helper_factory.call : view&.pick_helper
          return nil unless helper

          helper.do_pick(x_pos, y_pos)
          path = helper.respond_to?(:path_at) ? Array(helper.path_at(0)) : [helper.best_picked].compact
          path.find { |entity| RoomWalls.wall?(entity) }
        end

        def pick_point(view, x_pos, y_pos)
          return nil unless @input_point && view

          @input_point.pick(view, x_pos, y_pos)
          return nil if @input_point.respond_to?(:valid?) && !@input_point.valid?

          position = @input_point.position
          [RoomWalls.to_mm(position.x), RoomWalls.to_mm(position.y)]
        end

        def status(text)
          @last_status = text
          ::Sketchup.status_text = text if defined?(::Sketchup) && ::Sketchup.respond_to?(:status_text=)
        end
      end
    end
  end
end
