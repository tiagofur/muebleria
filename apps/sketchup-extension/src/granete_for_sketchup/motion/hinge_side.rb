# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Motion
      # The hinge side of a door, read from where its mounted hardware
      # REALLY sits in the furniture definition (#1575 / #1574).
      #
      # One rule for both consumers: the motion adapter pivots on this edge
      # and the selection payload publishes it as the actor's `swingSide`,
      # so the Inspector card describes the same side the door opens on.
      #
      # Frame (#414): a viewer facing the furniture front has +X on their
      # LEFT, so hardware clustered past the door's mid-width ⇒ 'left' (the
      # MAX-X edge pivots), else 'right' (the MIN-X edge). Purely geometric:
      # never reads names, roles, labels or the slot convention. nil when the
      # door or its hardware expose no bounds — the caller keeps its own
      # fallback.
      module HingeSide
        module_function

        def from_mounted_hardware(door, hardware)
          centers = Array(hardware).filter_map { |entity| center_x(entity) }
          return nil if centers.empty?
          return nil unless door.respond_to?(:bounds) &&
                            door.bounds.respond_to?(:min) && door.bounds.respond_to?(:max)

          mid_x = (door.bounds.min.x + door.bounds.max.x) / 2.0
          avg_x = centers.sum / centers.length
          avg_x > mid_x ? 'left' : 'right'
        rescue StandardError
          nil
        end

        def center_x(entity)
          return nil unless entity.respond_to?(:bounds) && entity.bounds.respond_to?(:center)

          entity.bounds.center.x
        rescue StandardError
          nil
        end
      end
    end
  end
end
