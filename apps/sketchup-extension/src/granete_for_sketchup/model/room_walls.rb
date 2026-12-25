# frozen_string_literal: true

require 'digest'
require 'json'

module Granete
  module SketchUpExtension
    # #1669 PS-6 (ADR-0011) — the room walls the designer draws in SketchUp.
    #
    # A wall is a NATIVE Group (never a FurnitureInstance, never in the
    # manifest) carrying the `granete_room` dictionary: a stable wall id
    # generated at creation (never derived from name/geometry), its space and
    # its local endpoints, thickness and height. The serializer reads the
    # groups back into the generated RoomGeometry shape, placing the stored
    # local endpoints through the group's CURRENT transformation — moving or
    # rotating a wall group keeps its identity and moves its geometry.
    #
    # Convention: the wall's thickness grows to the RIGHT of its drawn
    # direction, so the room lies on its LEFT (faceSide 'left'): draw the
    # room counter-clockwise seen from above. Walls are presentation/site
    # data: nothing here feeds the cut list, pricing or machining.
    # rubocop:disable-next Metrics/ModuleLength -- one cohesive wall model (build, read, serialize)
    module RoomWalls
      DICTIONARY = 'granete_room'
      SCHEMA_VERSION = 1
      KIND_WALL = 'wall'
      MM_PER_INCH = 25.4
      DEFAULT_THICKNESS_MM = 150.0
      DEFAULT_HEIGHT_MM = 2600.0
      DEFAULT_SPACE_NAME = 'Ambiente'
      MODEL_SPACE_ID_KEY = 'space_id'
      MIN_LENGTH_MM = 1.0

      # openings (#1674 PS-11): the wall's openings as stored (Openings).
      Wall = Struct.new(:wall_id, :space_id, :space_name, :start_mm, :end_mm, :thickness_mm, :height_mm, :openings,
                        :face_side, :scale, keyword_init: true)

      # Two groups share a wall id: a copy of a wall (Ctrl+move / copy-paste)
      # carries its dictionary. Publishing fails closed instead of guessing
      # which one is "the" wall.
      class DuplicateWallError < StandardError
        attr_reader :wall_ids

        def initialize(wall_ids)
          @wall_ids = wall_ids
          super('Hay muros repetidos (copias de un mismo muro). Borrá las copias y dibujalas con ' \
                '«Granete: dibujar muros» para que cada muro tenga su propia identidad.')
        end
      end

      # A wall is an identity born in SketchUp (no server id exists for site
      # geometry): a random v4 UUID. SecureRandom is avoided on purpose —
      # it goes through OpenSSL, which can freeze SketchUp on Windows; the
      # generator is seeded from the OS entropy instead.
      ID_RANDOM = Random.new(Random.new_seed)

      module_function

      def generate_id
        bytes = ID_RANDOM.bytes(16).bytes
        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        hex = bytes.map { |b| format('%02x', b) }.join
        "#{hex[0, 8]}-#{hex[8, 4]}-#{hex[12, 4]}-#{hex[16, 4]}-#{hex[20, 12]}"
      end

      def to_inches(millimetres)
        millimetres.to_f / MM_PER_INCH
      end

      def to_mm(inches)
        inches.to_f * MM_PER_INCH
      end

      # The model's single SketchUp space (v1): a stable id generated once and
      # stored on the model, never derived from the file name or geometry.
      def model_space(model, id_generator: -> { generate_id })
        id = model.get_attribute(DICTIONARY, MODEL_SPACE_ID_KEY)
        unless id.is_a?(String) && !id.strip.empty?
          id = id_generator.call
          model.set_attribute(DICTIONARY, MODEL_SPACE_ID_KEY, id)
        end
        [id, DEFAULT_SPACE_NAME]
      end

      # The four plan corners of a wall (mm): start, end, then offset to the
      # right by the thickness.
      def footprint_mm(start_mm, end_mm, thickness_mm)
        dx = end_mm[0] - start_mm[0]
        dy = end_mm[1] - start_mm[1]
        length = Math.hypot(dx, dy)
        raise ArgumentError, 'un muro necesita largo' if length < MIN_LENGTH_MM

        rx = dy / length * thickness_mm
        ry = -dx / length * thickness_mm
        [
          [start_mm[0], start_mm[1]],
          [end_mm[0], end_mm[1]],
          [end_mm[0] + rx, end_mm[1] + ry],
          [start_mm[0] + rx, start_mm[1] + ry]
        ]
      end

      # Creates one wall group in `entities` (call inside an operation).
      # Returns the group; raises before touching the model on bad input.
      def create_wall(entities, start_mm:, end_mm:, thickness_mm:, height_mm:, space_id:, space_name:,
                      id_generator: -> { generate_id })
        raise ArgumentError, 'el espesor debe ser mayor que 0' unless thickness_mm.to_f.positive?
        raise ArgumentError, 'el alto debe ser mayor que 0' unless height_mm.to_f.positive?

        footprint_mm(start_mm, end_mm, thickness_mm.to_f) # validates the length first
        group = entities.add_group
        group.name = 'Muro' if group.respond_to?(:name=)
        write_attributes(group, wall_id: id_generator.call, space_id: space_id, space_name: space_name,
                                start_mm: start_mm, end_mm: end_mm, thickness_mm: thickness_mm, height_mm: height_mm)
        rebuild_geometry(group)
        group
      end

      # Redraws the wall (local frame) from its attributes: one solid block
      # per stretch around its openings (#1674), each a sub-group. Call
      # inside an operation; the attributes are the source.
      def rebuild_geometry(group)
        start_mm = group.get_attribute(DICTIONARY, 'local_start_mm')
        end_mm = group.get_attribute(DICTIONARY, 'local_end_mm')
        thickness = group.get_attribute(DICTIONARY, 'thickness_mm').to_f
        height = group.get_attribute(DICTIONARY, 'height_mm').to_f
        length, along = wall_axis(start_mm, end_mm)
        group.entities.clear!
        Openings.blocks(length, height, Openings.read(group)).each do |(from, to, bottom, top)|
          draw_block(group.entities, footprint_mm(along.call(from), along.call(to), thickness), bottom, top)
        end
      end

      # [length, point-at-distance] of the wall line from start to end (mm).
      def wall_axis(start_mm, end_mm)
        length = Math.hypot(end_mm[0] - start_mm[0], end_mm[1] - start_mm[1])
        ux = (end_mm[0] - start_mm[0]) / length
        uy = (end_mm[1] - start_mm[1]) / length
        [length, ->(mm) { [start_mm[0] + (ux * mm), start_mm[1] + (uy * mm)] }]
      end

      def draw_block(entities, corners, bottom_mm, top_mm)
        block = entities.add_group
        points = corners.map { |(x, y)| Geom::Point3d.new(to_inches(x), to_inches(y), to_inches(bottom_mm)) }
        face = block.entities.add_face(points)
        face.reverse! if face.respond_to?(:normal) && face.normal.z.negative?
        face.pushpull(to_inches(top_mm - bottom_mm))
        block
      end

      def write_attributes(group, wall_id:, space_id:, space_name:, start_mm:, end_mm:, thickness_mm:, height_mm:)
        {
          'kind' => KIND_WALL,
          'schema_version' => SCHEMA_VERSION,
          'wall_id' => wall_id,
          'space_id' => space_id,
          'space_name' => space_name,
          'local_start_mm' => [start_mm[0].to_f, start_mm[1].to_f],
          'local_end_mm' => [end_mm[0].to_f, end_mm[1].to_f],
          'thickness_mm' => thickness_mm.to_f,
          'height_mm' => height_mm.to_f
        }.each { |key, value| group.set_attribute(DICTIONARY, key, value) }
      end

      def wall?(entity)
        entity.respond_to?(:get_attribute) && entity.get_attribute(DICTIONARY, 'kind') == KIND_WALL
      end

      # Every wall group at the model's top level, in world mm.
      def read_walls(entities)
        entities.select { |entity| wall?(entity) }.filter_map { |group| read_wall(group) }
      end

      def read_wall(group)
        get = ->(key) { group.get_attribute(DICTIONARY, key) }
        local_start = get.call('local_start_mm')
        local_end = get.call('local_end_mm')
        return nil unless valid_point?(local_start) && valid_point?(local_end)

        scale, face_side = Placement.read(group, local_start, local_end)
        return nil unless scale

        Wall.new(
          wall_id: get.call('wall_id'), space_id: get.call('space_id'), space_name: get.call('space_name'),
          start_mm: world_mm(group, local_start), end_mm: world_mm(group, local_end),
          thickness_mm: Placement.resize(get.call('thickness_mm'), scale.across),
          height_mm: Placement.resize(get.call('height_mm'), scale.up),
          openings: Placement.openings(Openings.read(group), scale), face_side: face_side, scale: scale
        )
      end

      def valid_point?(value)
        value.is_a?(Array) && value.size == 2 && value.all? { |v| v.is_a?(Numeric) && v.to_f.finite? }
      end

      def world_mm(group, local_mm)
        placed = Placement.point(group, local_mm)
        [round_mm(to_mm(placed.x)), round_mm(to_mm(placed.y))]
      end

      def round_mm(value)
        (value * 10).round / 10.0
      end

      # The generated RoomGeometry for publication, or nil without walls
      # (publish keeps working exactly as before). Raises DuplicateWallError
      # when two groups claim one wall id.
      def room_geometry(walls, captured_at:, measure_intent: 'preliminary')
        return nil if walls.empty?

        counts = walls.map(&:wall_id).tally
        duplicated = counts.select { |_, n| n > 1 }.keys.sort
        raise DuplicateWallError, duplicated unless duplicated.empty?

        spaces = walls.group_by(&:space_id).sort_by { |space_id, _| space_id.to_s }.map do |space_id, space_walls|
          {
            'spaceId' => space_id,
            'name' => space_walls.first.space_name.to_s.empty? ? DEFAULT_SPACE_NAME : space_walls.first.space_name,
            'walls' => space_walls.sort_by(&:wall_id).map { |wall| wall_contract(wall) },
            'openings' => space_openings(space_walls), 'utilities' => [], 'obstacles' => []
          }
        end
        {
          'spaces' => spaces,
          'provenance' => { 'source' => 'sketchup', 'measureIntent' => measure_intent, 'capturedAt' => captured_at }
        }
      end

      def space_openings(walls)
        walls.sort_by(&:wall_id).flat_map do |wall|
          (wall.openings || []).sort_by { |o| o['offset_mm'].to_f }.map { |o| Openings.contract(wall.wall_id, o) }
        end
      end

      def wall_contract(wall)
        {
          'wallId' => wall.wall_id, 'start' => wall.start_mm, 'end' => wall.end_mm,
          'thicknessMm' => wall.thickness_mm, 'heightMm' => wall.height_mm, 'faceSide' => wall.face_side || 'left'
        }
      end

      # Content fingerprint of the walls (not of the capture moment): the
      # publish idempotency key changes when the walls change, and only then.
      def fingerprint(geometry)
        return 'none' unless geometry

        Digest::SHA256.hexdigest(JSON.generate(geometry['spaces']))[0, 16]
      end

      # The walls of the active model ready to publish.
      # Walls live at the model ROOT (site geometry), whatever context is open.
      def for_model(model, now: Time.now)
        entities = model.entities # rubocop:disable SketchupSuggestions/ModelEntities -- walls are root site geometry
        room_geometry(read_walls(entities), captured_at: now.utc.strftime('%Y-%m-%dT%H:%M:%SZ'))
      end
    end
  end
end
