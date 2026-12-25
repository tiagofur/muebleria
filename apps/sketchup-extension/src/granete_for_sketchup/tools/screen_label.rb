# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Tools
      # View#draw_text takes a point in SCREEN pixels. A model point passed as
      # it is lands near the window corner instead of next to its geometry.
      module ScreenLabel
        module_function

        def point(view, world_point, lift: 0)
          return world_point unless view.respond_to?(:screen_coords)

          screen = view.screen_coords(world_point)
          ::Geom::Point3d.new(screen.x, screen.y - lift, 0)
        end
      end
    end
  end
end
