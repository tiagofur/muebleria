# frozen_string_literal: true

# rubocop:disable all

# Faithful-enough SketchUp API stub for unit tests. Models the host concepts
# the native entity model (#413/#415) depends on: ComponentDefinition vs
# ComponentInstance, definition-scoped entities, Geom::Transformation with
# axes/composition, per-entity attribute dictionaries, persistent_id and
# definition GUID locators, plus an undo journal so start/abort_operation
# rolls structural mutations back like the real host does.
module Geom
  Point3d = Struct.new(:x, :y, :z) do
    def to_a
      [x, y, z]
    end

    def +(other)
      Point3d.new(x + other.x.to_f, y + other.y.to_f, z + other.z.to_f)
    end

    # Host-faithful API shape: Point3d#transform(transformation) returns a
    # NEW transformed point. SketchUp's Geom::Transformation has no #transform
    # instance method — modeling only the real surface keeps phantom-method
    # bugs from passing unit tests.
    def transform(transformation)
      m = transformation.to_a
      Point3d.new(
        (m[0] * x) + (m[1] * y) + (m[2] * z) + m[3],
        (m[4] * x) + (m[5] * y) + (m[6] * z) + m[7],
        (m[8] * x) + (m[9] * y) + (m[10] * z) + m[11]
      )
    end
  end

  Vector3d = Struct.new(:x, :y, :z) do
    def to_a
      [x, y, z]
    end

    # Host-faithful: the real Vector3d#* is the CROSS product and refuses a
    # number — scaling a vector this way fails only inside SketchUp.
    def *(other)
      raise ArgumentError, 'Cannot convert argument to Geom::Vector3d' unless other.respond_to?(:z)

      Vector3d.new((y * other.z) - (z * other.y), (z * other.x) - (x * other.z), (x * other.y) - (y * other.x))
    end

    # Host-faithful: Vector3d#transform applies the direction (3x3) part
    # of a transformation — no translation, exactly like the real API.
    def transform(transformation)
      m = transformation.to_a
      Vector3d.new(
        (m[0] * x) + (m[1] * y) + (m[2] * z),
        (m[4] * x) + (m[5] * y) + (m[6] * z),
        (m[8] * x) + (m[9] * y) + (m[10] * z)
      )
    end
  end

  class BoundingBox
    attr_accessor :width, :height, :depth, :min, :max

    def initialize(width = 0.0, height = 0.0, depth = 0.0)
      @width = width
      @height = height
      @depth = depth
      # Host-faithful corners (BoundingBox#min/#max): defaults coherent
      # with the size constructor; placement tests set them explicitly.
      @min = Point3d.new(0.0, 0.0, 0.0)
      @max = Point3d.new(width, height, depth)
    end

    def empty?
      @width.to_f <= 0.0 && @height.to_f <= 0.0 && @depth.to_f <= 0.0
    end

    def diagonal
      Math.sqrt((@width.to_f**2) + (@height.to_f**2) + (@depth.to_f**2))
    end
  end

  # 4x4 rigid transform, row-major like SketchUp's to_a:
  # [Xx Yx Zx Tx  Xy Yy Zy Ty  Xz Yz Zz Tz  0 0 0 1]
  # (a * b) applies b first, then a — SketchUp composition semantics.
  class Transformation
    attr_reader :matrix

    def self.identity
      new
    end

    def self.translation(vector)
      t = new
      t.matrix[3] = vector.x.to_f
      t.matrix[7] = vector.y.to_f
      t.matrix[11] = vector.z.to_f
      t
    end

    def self.scaling(*args)
      t = new
      sx = sy = sz = 1.0
      case args.length
      when 1
        sx = sy = sz = args[0].to_f
      when 3
        sx = args[0].to_f
        sy = args[1].to_f
        sz = args[2].to_f
      when 4
        sx = args[1].to_f
        sy = args[2].to_f
        sz = args[3].to_f
      end
      t.matrix[0] = sx
      t.matrix[5] = sy
      t.matrix[10] = sz
      t
    end

    def self.rotation(point, vector, angle)
      c = Math.cos(angle.to_f)
      s = Math.sin(angle.to_f)
      len = Math.sqrt((vector.x.to_f**2) + (vector.y.to_f**2) + (vector.z.to_f**2))
      len = 1.0 if len.zero?
      ux = vector.x.to_f / len
      uy = vector.y.to_f / len
      uz = vector.z.to_f / len

      r00 = c + (ux * ux * (1 - c))
      r01 = (ux * uy * (1 - c)) - (uz * s)
      r02 = (ux * uz * (1 - c)) + (uy * s)

      r10 = (uy * ux * (1 - c)) + (uz * s)
      r11 = c + (uy * uy * (1 - c))
      r12 = (uy * uz * (1 - c)) - (ux * s)

      r20 = (uz * ux * (1 - c)) - (uy * s)
      r21 = (uz * uy * (1 - c)) + (ux * s)
      r22 = c + (uz * uz * (1 - c))

      px = point.x.to_f
      py = point.y.to_f
      pz = point.z.to_f

      tx = px - ((r00 * px) + (r01 * py) + (r02 * pz))
      ty = py - ((r10 * px) + (r11 * py) + (r12 * pz))
      tz = pz - ((r20 * px) + (r21 * py) + (r22 * pz))

      t = new
      t.matrix[0] = r00
      t.matrix[1] = r01
      t.matrix[2] = r02
      t.matrix[3] = tx

      t.matrix[4] = r10
      t.matrix[5] = r11
      t.matrix[6] = r12
      t.matrix[7] = ty

      t.matrix[8] = r20
      t.matrix[9] = r21
      t.matrix[10] = r22
      t.matrix[11] = tz
      t
    end

    # Maps the local axes onto xaxis/yaxis/zaxis with the given origin:
    # world_point = origin + xaxis·local_x + yaxis·local_y + zaxis·local_z.
    def self.axes(origin, xaxis, yaxis, zaxis)
      t = new
      t.set_column(0, xaxis)
      t.set_column(1, yaxis)
      t.set_column(2, zaxis)
      t.matrix[3] = origin.x.to_f
      t.matrix[7] = origin.y.to_f
      t.matrix[11] = origin.z.to_f
      t
    end

    # Host-faithful: Transformation.new also accepts the 16 values of #to_a.
    def initialize(values = nil)
      @matrix = if values.is_a?(Array) && values.length == 16
                  values.map(&:to_f)
                else
                  [1.0, 0.0, 0.0, 0.0,
                   0.0, 1.0, 0.0, 0.0,
                   0.0, 0.0, 1.0, 0.0,
                   0.0, 0.0, 0.0, 1.0]
                end
      yield self if block_given?
    end

    def set_column(index, vector)
      @matrix[index] = vector.x.to_f
      @matrix[4 + index] = vector.y.to_f
      @matrix[8 + index] = vector.z.to_f
    end

    def [](row, col)
      @matrix[(row * 4) + col]
    end

    def to_a
      @matrix.dup
    end

    def origin
      Point3d.new(@matrix[3], @matrix[7], @matrix[11])
    end

    def xaxis
      Vector3d.new(@matrix[0], @matrix[4], @matrix[8])
    end

    def yaxis
      Vector3d.new(@matrix[1], @matrix[5], @matrix[9])
    end

    def zaxis
      Vector3d.new(@matrix[2], @matrix[6], @matrix[10])
    end

    def *(other)
      product = self.class.new
      4.times do |r|
        4.times do |c|
          sum = 0.0
          4.times { |k| sum += self[r, k] * other[k, c] }
          product.matrix[(r * 4) + c] = sum
        end
      end
      product
    end

    def ==(other)
      return false unless other.is_a?(Transformation)

      to_a.zip(other.to_a).all? { |a, b| (a - b).abs <= 1e-9 }
    end

    def eql?(other)
      self == other
    end

    def hash
      to_a.map { |v| v.round(9) }.hash
    end
  end
end

# Host base classes so runtime `is_a?` guards behave exactly like the real
# API: in SketchUp a Group also responds to #definition, so entity TYPE is
# the only host-accurate native/legacy discriminator (#415/#416). Defined
# before the stubs so they can subclass; the Sketchup module below reopens
# this one with the rest of the host surface.
module Sketchup
  class ComponentInstance
  end

  class Group
  end

  class View
  end

  class Face
  end

  class Edge
  end

  class ComponentDefinition
  end

  # Fan triangulation only. The real host triangulator (Sketchup::Face#mesh)
  # handles arbitrary concave polygons and holes; this stub models the API
  # surface for unit tests whose fixtures are fan-safe (convex or fan-valid
  # concave outlines). Real triangulation parity is proven by the TestUp host
  # smokes, never by this stub.
  class PolygonMesh
    def initialize(points)
      @points = points
      # Host-faithful shape: polygon rows of 1-based point indices (fan
      # triangulation here; the real host triangulator is exercised by the
      # TestUp host smokes).
      @polygons = points.length > 2 ? (1...(points.length - 1)).map { |i| [1, i + 1, i + 2] } : []
    end

    def points
      @points.dup
    end

    def count_polygons
      @polygons.length
    end

    def polygons
      @polygons.dup
    end
  end

  # Host-faithful Layer ("Tag" in modern UI naming) surface: the real
  # Sketchup::Layer exposes name + visible?.
  class Layer
    attr_accessor :name

    def initialize(name = '')
      @name = name
      @visible = true
    end

    def visible?
      @visible
    end

    def visible=(flag)
      @visible = !!flag
    end
  end

  # Host-faithful Layers collection (Model#layers → Layers#add(name)).
  class Layers
    include Enumerable

    def initialize
      @layers = []
    end

    def each(&block)
      @layers.each(&block)
    end

    def add(name)
      layer = Layer.new(name)
      @layers << layer
      layer
    end
  end

  def self.version
    '24.0.145-stub'
  end
end

module SketchupStub
  @entity_seq = 0
  @guid_seq = 0
  @undo_frames = []
  @undo_history = []

  class Menu
    attr_reader :items

    def initialize
      @items = []
    end

    def add_item(label, &block)
      @items << [label, block]
      @items.length
    end
  end

  # Host-faithful Entity#entityID surface: a unique id within the model
  # session — the stable same-entity identity SketchUp actually exposes
  # (Sketchup::Entity defines no #==).
  module EntityIdStub
    def entityID
      @granete_entity_id ||= SketchupStub.next_entity_id
    end
  end

  class FaceStub < Sketchup::Face
    include EntityIdStub
    attr_accessor :normal, :material
    attr_reader :points

    # Host-faithful (#1342 lesson 3, again): the real add_face derives the
    # face's normal FROM THE WINDING (right-hand rule). The fixed +Z normal
    # let the all-inward bevel wedge escape every suite — a stub that cannot
    # see orientation cannot catch orientation bugs.
    def initialize(points = [])
      @normal = Geom::Vector3d.new(*FaceStub.winding_normal(points))
      @material = nil
      @points = points
    end

    def self.winding_normal(points)
      nx = ny = nz = 0.0
      points.each_with_index do |point, index|
        nxt = points[(index + 1) % points.size]
        nx += (point.y - nxt.y) * (point.z + nxt.z)
        ny += (point.z - nxt.z) * (point.x + nxt.x)
        nz += (point.x - nxt.x) * (point.y + nxt.y)
      end
      length = Math.sqrt((nx * nx) + (ny * ny) + (nz * nz))
      return [0.0, 0.0, 1.0] if length < 1.0e-12

      [nx / length, ny / length, nz / length]
    end

    def reverse!
      @normal = Geom::Vector3d.new(-@normal.x, -@normal.y, -@normal.z)
      self
    end

    def pushpull(_distance)
      true
    end

    def mesh
      Sketchup::PolygonMesh.new(@points)
    end

    # Host-faithful: Face#vertices returns Vertex objects exposing
    # #position (used by the placement base-plane scan, #469 incr. 3).
    def vertices
      @points.map { |point| VertexStub.new(point) }
    end

    # Host-faithful: Face#bounds is the face's box in its own container
    # coordinates (memoized — stub points never move after creation).
    def bounds
      @bounds ||= begin
        box = Geom::BoundingBox.new
        box.min = Geom::Point3d.new(@points.map(&:x).min, @points.map(&:y).min, @points.map(&:z).min)
        box.max = Geom::Point3d.new(@points.map(&:x).max, @points.map(&:y).max, @points.map(&:z).max)
        box
      end
    end
  end

  # Host-faithful Vertex surface for face-derived scans.
  class VertexStub
    attr_reader :position

    def initialize(position)
      @position = position
    end
  end

  # Host-faithful Drawingelement visibility surface: the OWN hidden flag
  # (visible?) and the element's Layer/Tag (REAL API surface). Effective
  # visibility through a full instance path is Model#drawing_element_visible?.
  module DrawingElementVisibility
    def visible?
      !@hidden
    end

    def visible=(flag)
      @hidden = !flag
    end

    def layer
      @layer ||= SketchupStub.active_model.layers.to_a.first
    end

    def layer=(target)
      @layer = target
    end
  end

  class TextureStub
    attr_accessor :filename, :size, :width, :height

    def initialize(filename)
      @filename = filename
      @size = nil
      @width = nil
      @height = nil
    end
  end

  class MaterialStub
    attr_accessor :color
    attr_reader :texture

    def initialize(name)
      @name = name
      @color = nil
      @texture = nil
    end

    def texture=(path)
      @texture_loads = texture_loads + 1
      @texture = path ? TextureStub.new(path) : nil
    end

    # How many times the host read an image for this material.
    def texture_loads
      @texture_loads || 0
    end

    def name
      @name
    end
  end

  class MaterialsStub
    attr_reader :materials

    def initialize
      @materials = {}
    end

    def [](name)
      @materials[name]
    end

    def add(name)
      material = MaterialStub.new(name)
      @materials[name] = material
      material
    end
  end

  module AttributeContainer
    def attributes
      @attributes ||= {}
    end

    def set_attribute(dictionary, key, value)
      attribute_key = [dictionary, key]
      previous = attributes[attribute_key]
      existed = attributes.key?(attribute_key)
      SketchupStub.record_undo do
        existed ? attributes[attribute_key] = previous : attributes.delete(attribute_key)
      end
      attributes[attribute_key] = value
    end

    def get_attribute(dictionary, key)
      attributes[[dictionary, key]]
    end

    # Host-faithful for the (dictionary, key) form: removes that one key;
    # the other keys of the dictionary stay.
    def delete_attribute(dictionary, key)
      attribute_key = [dictionary, key]
      return unless attributes.key?(attribute_key)

      previous = attributes.delete(attribute_key)
      SketchupStub.record_undo { attributes[attribute_key] = previous }
    end
  end

  # Sketchup::Material is an Entity: it carries attributes like the rest.
  class MaterialStub
    include AttributeContainer
  end

  # Host-faithful: every Sketchup Entity (faces included) carries
  # attribute dictionaries — reconciliation scans read them on faces;
  # every Drawingelement carries the own-visibility/layer surface.
  class FaceStub
    include AttributeContainer
    include DrawingElementVisibility
  end

  class GroupStub < Sketchup::Group
    include EntityIdStub
    include AttributeContainer
    include DrawingElementVisibility

    # Host-faithful: a real Group exposes its placement transformation
    # (#416 migration reads it to preserve the world placement).
    attr_accessor :name, :material, :transformation
    attr_reader :entities

    def initialize(name = "")
      super()
      @name = name
      @material = nil
      @entities = EntitiesStub.new
      @transformation = Geom::Transformation.new
    end

    # Host-faithful: a real SketchUp Group also wraps a ComponentDefinition,
    # so respond_to?(:definition) must never be used as a native check.
    def definition
      @group_definition ||= ComponentDefinitionStub.new(@name)
    end
  end

  class ComponentDefinitionStub < Sketchup::ComponentDefinition
    include AttributeContainer

    attr_accessor :name
    attr_reader :entities, :instances, :guid

    def bounds
      @bounds ||= begin
        has_entities = entities && !entities.to_a.empty?
        Geom::BoundingBox.new(has_entities ? 1.0 : 0.0, has_entities ? 1.0 : 0.0, has_entities ? 1.0 : 0.0)
      end
    end

    def bounds=(b)
      @bounds = b
    end

    def initialize(name = "")
      @name = name
      @entities = EntitiesStub.new
      @instances = []
      @guid = "su-def-guid-#{SketchupStub.next_guid}"
    end

    def add_instance(transform)
      instance = ComponentInstanceStub.new(self, transform)
      @instances << instance
      instance
    end

    def remove_instance(instance)
      @instances.delete(instance)
    end

    # Undo-journal re-registration: keeps instance object identity stable
    # across rollback instead of recreating objects.
    def add_instance_noreg(instance)
      @instances.push(instance) unless @instances.include?(instance)
    end
  end

  class ComponentInstanceStub < Sketchup::ComponentInstance
    include EntityIdStub
    include AttributeContainer
    include DrawingElementVisibility

    attr_accessor :name, :material, :transformation, :bounds
    attr_reader :definition, :persistent_id

    def initialize(definition, transform)
      super()
      @definition = definition
      @transformation = transform
      @name = ""
      @material = nil
      # Host-faithful: ComponentInstance#bounds is the world-space box of
      # the occurrence (the real host derives it; the stub defaults to the
      # definition box and tests may override per instance).
      @bounds = definition.bounds
      @persistent_id = SketchupStub.next_persistent_id
    end

    def valid?
      true
    end

    def model
      SketchupStub.active_model
    end

    # Host-faithful ComponentInstance#make_unique: isolate this instance from
    # any siblings that share its definition while preserving object identity
    # and transformation. The builder immediately replaces the copied contents,
    # so the stub only needs a distinct definition container.
    def make_unique
      return self if @definition.instances.length <= 1

      previous_definition = @definition
      unique_definition = SketchupStub.active_model.definitions.add(previous_definition.name)
      previous_definition.remove_instance(self)
      unique_definition.add_instance_noreg(self)
      @definition = unique_definition
      SketchupStub.record_undo do
        unique_definition.remove_instance(self)
        previous_definition.add_instance_noreg(self)
        @definition = previous_definition
      end
      self
    end
  end

  class DefinitionListStub
    include Enumerable

    def initialize
      @definitions = {}
    end

    def each(&block)
      @definitions.each_value(&block)
    end

    def [](name)
      @definitions[name]
    end

    def add(name)
      unique = unique_name(name)
      definition = ComponentDefinitionStub.new(unique)
      @definitions[unique] = definition
      SketchupStub.record_undo { @definitions.delete(unique) }
      definition
    end

    def unique_name(base_name)
      return base_name unless @definitions.key?(base_name)

      index = 2
      index += 1 while @definitions.key?("#{base_name} ##{index}")
      "#{base_name} ##{index}"
    end

    def remove(definition)
      name = definition.respond_to?(:name) ? definition.name : definition
      return false unless @definitions.key?(name)

      removed = @definitions[name]
      SketchupStub.record_undo { @definitions[name] = removed }
      @definitions.delete(name)
      true
    end

    def load(path)
      return nil unless path && File.file?(path)

      content = begin
        File.binread(path)
      rescue StandardError
        ''
      end
      return nil if content.include?('CORRUPT_SKP') || content.empty?

      name = File.basename(path, '.*')
      @definitions[name] ||= ComponentDefinitionStub.new(name)
    end
  end

  # Host-faithful PickHelper surface (#470): built with the entity the
  # do_pick/best_picked pair would resolve for a click (nil models a click
  # on empty viewport space). path_at mirrors the real root→leaf path API.
  class PickHelperStub
    def initialize(picked_entity)
      @picked_entity = picked_entity
    end

    def do_pick(_x, _y)
      @picked_entity ? 1 : 0
    end

    def best_picked
      @picked_entity
    end

    def path_at(_index)
      [@picked_entity].compact
    end
  end

  # Host-faithful tool STACK (Sketchup::Tools#push_tool/#pop_tool): pushes
  # are recorded and pop restores the previous tool — the surface the
  # overlay lifecycle uses to hand the viewport back exactly as it was.
  class ToolsStub
    attr_reader :pushes, :pops

    def initialize
      @stack = []
      @pushes = []
      @pops = 0
    end

    def push_tool(tool)
      @stack.push(tool)
      @pushes.push(tool)
      tool.activate if tool.respond_to?(:activate)
      true
    end

    def pop_tool
      @pops += 1
      popped = @stack.pop
      popped&.deactivate(nil) if popped.respond_to?(:deactivate)
      @stack.last
    end

    def active_tool
      @stack.last
    end
  end

  class SelectionStub
    include Enumerable

    attr_reader :items, :observers

    def initialize
      @items = []
      @observers = []
    end

    def each(&block)
      @items.each(&block)
    end

    def to_a
      @items.dup
    end

    def empty?
      @items.empty?
    end

    def length
      @items.length
    end
    alias size length

    def add(entity)
      @items << entity
      notify_change
    end

    def clear
      @items.clear
      notify_cleared
    end

    def first
      @items.first
    end

    def add_observer(observer)
      @observers << observer
    end

    def remove_observer(observer)
      @observers.delete(observer)
    end

    private

    def notify_change
      @observers.each { |o| o.onSelectionBulkChange(self) if o.respond_to?(:onSelectionBulkChange) }
    end

    def notify_cleared
      @observers.each { |o| o.onSelectionCleared(self) if o.respond_to?(:onSelectionCleared) }
    end
  end

  class EntitiesStub
    include Enumerable

    attr_reader :groups, :instances, :faces

    def initialize
      @groups = []
      @instances = []
      @faces = []
      @observers = []
    end

    def add_observer(observer)
      @observers << observer unless @observers.include?(observer)
    end

    def remove_observer(observer)
      @observers.delete(observer)
    end

    def each(&block)
      (@groups + @instances + @faces).each(&block)
    end

    def add(item)
      case item
      when GroupStub then @groups << item
      when ComponentInstanceStub then @instances << item
      when FaceStub then @faces << item
      end
      @observers.dup.each { |obs| obs.onElementAdded(self, item) if obs.respond_to?(:onElementAdded) }
      item
    end

    def add_group
      group = GroupStub.new
      SketchupStub.record_undo { @groups.delete(group) }
      @groups << group
      group
    end

    def add_face(points)
      # Host-faithful: SketchUp refuses degenerate faces — fewer than three
      # DISTINCT vertices is not a face and the real host fails instead of
      # drawing garbage. Consecutive repeated vertices collapse exactly like
      # the host's vertex welding.
      collapsed = [points.first]
      points.drop(1).each do |point|
        last = collapsed.last
        same = (point.x - last.x).abs < 1.0e-9 &&
               (point.y - last.y).abs < 1.0e-9 &&
               (point.z - last.z).abs < 1.0e-9
        collapsed << point unless same
      end
      if collapsed.size < 3
        raise ArgumentError,
              'add_face: menos de tres vértices distintos no forman una cara (host-faithful)'
      end

      face = FaceStub.new(points)
      SketchupStub.record_undo { @faces.delete(face) }
      @faces << face
      face
    end

    def add_instance(definition, transform)
      instance = definition.add_instance(transform)
      SketchupStub.record_undo do
        @instances.delete(instance)
        definition.remove_instance(instance)
      end
      @instances << instance
      instance
    end

    def clear!
      groups = @groups.dup
      instances = @instances.dup
      faces = @faces.dup
      parents = instances.map { |i| [i, i.definition] }
      SketchupStub.record_undo do
        @groups.replace(groups)
        @faces.replace(faces)
        @instances.replace(instances)
        parents.each { |instance, definition| definition.add_instance_noreg(instance) }
      end
      # detaching an instance from the scene also unregisters it from its
      # definition's live instance list, like the real host reports.
      instances.each { |instance| instance.definition.remove_instance(instance) }
      @groups.clear
      @instances.clear
      @faces.clear
      true
    end

    def erase_entities(entities)
      list = Array(entities)
      SketchupStub.record_undo do
        list.each do |entity|
          case entity
          when GroupStub then @groups.push(entity)
          when ComponentInstanceStub
            @instances.push(entity)
            entity.definition.add_instance_noreg(entity)
          when FaceStub then @faces.push(entity)
          end
        end
      end
      list.each do |entity|
        @groups.delete(entity)
        @instances.delete(entity)
        @faces.delete(entity)
        entity.definition.remove_instance(entity) if entity.is_a?(ComponentInstanceStub)
        @observers.dup.each do |observer|
          observer.onElementRemoved(self, entity.persistent_id) if observer.respond_to?(:onElementRemoved)
        end
      end
      true
    end
  end

  class ViewStub < Sketchup::View
    attr_reader :images_written, :invalidations, :zoomed_entities
    # Host-faithful: View#camera (the wall-snap room-side reference).
    attr_accessor :camera

    def initialize
      @images_written = []
      @invalidations = 0
      @zoomed_entities = []
      @camera = nil
    end

    # Overlay tool surface (#470): invalidations are observable so tests can
    # prove the tool refreshes the viewport without touching the model.
    def invalidate
      @invalidations += 1
      true
    end

    # #466 viewport framing: camera zoom calls are observable so tests can
    # prove issue navigation frames the exact entity (view state only).
    def zoom(entity_or_entities)
      @zoomed_entities << entity_or_entities
      true
    end

    def write_image(filename_or_options, width = 640, height = 480, antialias = false, _compression = 0.0)
      if filename_or_options.is_a?(Hash)
        filename = filename_or_options[:filename] || filename_or_options['filename']
        w = filename_or_options[:width] || filename_or_options['width'] || width
        h = filename_or_options[:height] || filename_or_options['height'] || height
        a = filename_or_options[:antialias] || filename_or_options['antialias'] || antialias
      else
        filename = filename_or_options
        w = width
        h = height
        a = antialias
      end
      raise ArgumentError, 'filename required' unless filename

      File.binwrite(filename, "PNG-STUB-#{w}x#{h}-#{a}")
      @images_written << filename
      true
    end
  end

  class ModelStub
    include AttributeContainer

    attr_reader :active_entities, :selection, :definitions, :materials, :operations,
                :selected_tools, :observers, :layers, :tools
    attr_accessor :active_view
    # Host-faithful Model#active_path: the open instance chain (root→innermost
    # open context), [] while editing the model root. Read by native-selection
    # semantics (#470) and by the #476 owner recovery; written by the native
    # double-click context entry.
    attr_accessor :active_path

    def initialize
      @active_entities = EntitiesStub.new
      @selection = SelectionStub.new
      @definitions = DefinitionListStub.new
      @materials = MaterialsStub.new
      @layers = ::Sketchup::Layers.new
      @layers.add('Layer0')
      @operations = []
      @selected_tools = []
      @tools = ToolsStub.new
      @active_view = ViewStub.new
      @active_path = []
      @observers = []
    end

    # Host-faithful Model#close_active: leaves the open editing context
    # ONE level (no-op at the model root). Like the real host, leaving a
    # context DROPS a selection that lives inside the closed context.
    def close_active
      @active_path = @active_path[0...-1] || []
      @selection.clear
      true
    end

    # Host-faithful Model#drawing_element_visible?(path) (REAL API,
    # SketchUp 2020+): reports whether the element at the end of the
    # instance path is visible given the CURRENT model state — own
    # hidden flags AND Layer/Tag visibility along the WHOLE path. Accepts
    # an Array<Drawingelement> like the real host.
    def drawing_element_visible?(path)
      elements = path.respond_to?(:to_a) ? path.to_a : Array(path)
      elements.all? do |element|
        own_visible = element.respond_to?(:visible?) ? element.visible? : true
        layer = element.respond_to?(:layer) ? element.layer : nil
        layer_visible = layer.respond_to?(:visible?) ? layer.visible? : true
        own_visible && layer_visible
      end
    end

    def entities
      @active_entities
    end

    def add_observer(observer)
      @observers << observer unless @observers.include?(observer)
    end

    def remove_observer(observer)
      @observers.delete(observer)
    end

    def notify_post_save
      @observers.dup.each { |observer| observer.onPostSaveModel(self) if observer.respond_to?(:onPostSaveModel) }
    end

    # #470 overlay tool lifecycle: selecting tools is recorded (never a
    # structural mutation — no undo frame, no entity change).
    def select_tool(tool)
      @selected_tools << tool
      true
    end

    def start_operation(name, disable_ui = true)
      @operations << [:start, name, disable_ui]
      SketchupStub.begin_undo_frame
    end

    def commit_operation
      @operations << :commit
      SketchupStub.commit_undo_frame
    end

    def abort_operation
      @operations << :abort
      SketchupStub.abort_undo_frame
    end

    # #392 / DT-8 host export surface: save_copy writes a byte-identical
    # stub payload per model revision (never the user's document path).
    # Preview image export is performed via active_view.write_image.
    def save_copy(path)
      File.binwrite(path, "SKP-STUB-#{object_id}")
      true
    end
  end

  class << self
    attr_reader :loaded_files, :menus, :observers, :registered_extensions, :toolbars,
                :send_actions, :messageboxes
    attr_accessor :preferences, :active_model

    def reset!
      @loaded_files = {}
      @menus = Hash.new { |hash, key| hash[key] = Menu.new }
      @observers = []
      @registered_extensions = []
      @active_model = ModelStub.new
      @preferences = Hash.new { |hash, key| hash[key] = {} }
      @toolbars = []
      @send_actions = []
      @messageboxes = []
      @entity_seq = 0
      @guid_seq = 0
      @undo_frames = []
      @undo_history = []
      UI::HtmlDialog.reset! if defined?(UI::HtmlDialog)
    end

    # --- undo journal: structural mutations roll back on abort_operation ---

    def begin_undo_frame
      @undo_frames << []
    end

    def commit_undo_frame
      frame = @undo_frames.pop
      @undo_history << frame if frame
    end

    def abort_undo_frame
      @undo_frames.pop&.reverse_each(&:call)
    end

    def record_undo(&block)
      @undo_frames.last&.push(block)
    end

    def undo
      @undo_history.pop&.reverse_each(&:call)
    end

    def next_persistent_id
      @entity_seq += 1
    end

    def next_entity_id
      @entity_id_seq = (@entity_id_seq || 0) + 1
    end

    def next_guid
      @guid_seq += 1
    end

    def read_default(namespace, key, default = nil)
      prefs = @preferences[namespace]
      prefs.key?(key) ? prefs[key] : default
    end

    def write_default(namespace, key, value)
      @preferences[namespace][key] = value
      value
    end
  end

  reset!
end

def file_loaded?(path)
  SketchupStub.loaded_files.key?(File.expand_path(path))
end

def file_loaded(path)
  SketchupStub.loaded_files[File.expand_path(path)] = true
end

module Sketchup
  class AppObserver
  end

  class SelectionObserver
  end

  class EntitiesObserver
  end

  class ModelObserver
  end

  # Minimal color for overlay drawing tests (#470).
  class Color
    attr_reader :red, :green, :blue

    def initialize(red = 0, green = 0, blue = 0, _alpha = 255)
      @red = red
      @green = green
      @blue = blue
    end
  end

  def self.register_extension(extension, enabled)
    SketchupStub.registered_extensions << [extension, enabled]
  end

  def self.send_action(action)
    SketchupStub.send_actions << action
    SketchupStub.undo if action == 'editUndo:'
  end

  def self.require(path)
    Kernel.require("#{path}.rb")
  end

  def self.add_observer(observer)
    SketchupStub.observers << observer
  end

  def self.remove_observer(observer)
    SketchupStub.observers.delete(observer)
  end

  def self.active_model
    SketchupStub.active_model
  end

  def self.read_default(namespace, key, default = nil)
    SketchupStub.read_default(namespace, key, default)
  end

  def self.write_default(namespace, key, value)
    SketchupStub.write_default(namespace, key, value)
  end
end

module UI
  def self.menu(name)
    SketchupStub.menus[name]
  end

  # Records the text instead of blocking: tests assert what the user was told.
  def self.messagebox(message, *_args)
    SketchupStub.messageboxes << message
    1
  end

  class Command
    attr_accessor :tooltip, :status_bar_text, :small_icon, :large_icon

    def initialize(_title, &block)
      @block = block
    end

    def call
      @block&.call
    end
  end

  class Toolbar
    attr_reader :name, :items

    def initialize(name)
      @name = name
      @items = []
      SketchupStub.toolbars << self
    end

    def add_item(command)
      @items << command
      command
    end

    def restore
      true
    end
  end

  class HtmlDialog
    STYLE_DIALOG = 1
    STYLE_WINDOW = 2
    STYLE_UTILITY = 3
    CEF_VERSION = "137.0.7151.121"

    class << self
      attr_reader :instances

      def reset!
        @instances = []
      end
    end

    reset!

    attr_reader :callbacks, :executed_scripts, :file, :properties

    def initialize(properties)
      @properties = properties
      @callbacks = {}
      @executed_scripts = []
      @visible = false
      self.class.instances << self
    end

    def add_action_callback(name, &block)
      @callbacks[name] = block
    end

    def bring_to_front
      @brought_to_front = true
    end

    def close
      @visible = false
      @on_closed&.call
      @callbacks.clear
    end

    def execute_script(script)
      @executed_scripts << script
    end

    def set_file(path)
      @file = path
    end

    def set_on_closed(&block)
      @on_closed = block
    end

    def show
      @visible = true
    end

    def visible?
      @visible
    end
  end
end

# OpenGL draw-mode constants for overlay tool tests (#470): SketchUp exposes
# these at top level; the values match the host.
GL_POINTS = 0x0001 unless defined?(GL_POINTS)
GL_LINES = 0x0002 unless defined?(GL_LINES)
GL_LINE_LOOP = 0x0003 unless defined?(GL_LINE_LOOP)
GL_LINE_STRIP = 0x0004 unless defined?(GL_LINE_STRIP)
