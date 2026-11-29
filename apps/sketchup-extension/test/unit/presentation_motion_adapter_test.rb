# frozen_string_literal: true

require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/motion/presentation_pose_store'
require_relative '../../src/granete_for_sketchup/motion/hinge_side'
require_relative '../../src/granete_for_sketchup/motion/presentation_motion_adapter'

# PresentationMotionAdapter (#529). Geometry contract under test (#414
# furniture frame: X width, Y depth with FRONT at +Y, Z height): a viewer
# FACING the furniture front has +X on their LEFT, so hinge-left = the
# door's MAX-X edge and hinge-right = the origin (MIN-X) edge; the free
# edge must sweep toward +Y (outward). Direction is asserted through
# concrete points: the hinge point stays fixed and the free edge moves
# out. Plus the owner regressions: zero drift over many cycles, mounted
# hardware moves solidary, closing restores the exact closed matrices,
# and the swing side is per-call (never frozen by the first toggle).
# #1717: the pose lives in the model — an adapter built over actors an
# earlier session left open reads them open.
class PresentationMotionAdapterTest < Minitest::Test
  PoseStore = Granete::SketchUpExtension::Motion::PresentationPoseStore

  class FakeBounds
    attr_reader :width

    def initialize(width)
      @width = width
    end
  end

  # Host-faithful: every SketchUp entity carries attribute dictionaries —
  # that is where the pose record lives.
  class FakeComponentInstance
    include SketchupStub::AttributeContainer

    attr_accessor :transformation, :persistent_id
    attr_reader :definition

    def initialize(persistent_id, transformation, width = 15.0)
      @persistent_id = persistent_id
      @transformation = transformation
      @definition = Struct.new(:bounds).new(FakeBounds.new(width))
    end
  end

  class WriteCountingDoor < FakeComponentInstance
    attr_reader :transform_writes

    def initialize(*)
      super
      @transform_writes = []
    end

    def transformation=(transform)
      @transform_writes << transform
      super
    end
  end

  def setup
    SketchupStub.reset! if defined?(SketchupStub)
    # Door closed pose: panel x∈[10,25] (width 15), at the front y=1,
    # z∈[0,10]. Hinge-left edge = x=25; hinge-right edge = x=10.
    @door_closed = Geom::Transformation.translation(Geom::Vector3d.new(10.0, 1.0, 0.0))
    @door = FakeComponentInstance.new('door-1', @door_closed, 15.0)

    @handle_closed = Geom::Transformation.translation(Geom::Vector3d.new(12.0, 1.5, 5.0))
    @handle = FakeComponentInstance.new('handle-1', @handle_closed)

    @hinge_closed = Geom::Transformation.translation(Geom::Vector3d.new(24.0, 0.5, 2.0))
    @hinge = FakeComponentInstance.new('hinge-1', @hinge_closed)
  end

  def motions
    [{
      'id' => 'slot-0',
      'doorSlotIndex' => 0,
      'componentInstanceIds' => ['door-1'],
      'motion' => { 'kind' => 'rotate', 'openAngleDeg' => 90.0 }
    }]
  end

  def build_adapter
    Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      motions, { 'door-1' => @door }, { 'door-1' => [@handle, @hinge] }
    )
  end

  def adapter
    @adapter ||= build_adapter
  end

  def point_at(coord_x, coord_y, coord_z)
    Geom::Point3d.new(coord_x, coord_y, coord_z)
  end

  def assert_close(expected_point, actual_point, msg, epsilon = 1e-6)
    assert_in_delta expected_point.x, actual_point.x, epsilon, "#{msg} (x)"
    assert_in_delta expected_point.y, actual_point.y, epsilon, "#{msg} (y)"
    assert_in_delta expected_point.z, actual_point.z, epsilon, "#{msg} (z)"
  end

  def test_open_left_hinges_max_x_edge_and_sweeps_outward
    adapter.apply_motion('slot-0', 1.0, nil, side: 'left')
    posed = @door.transformation

    # Door LOCAL corners (box x∈[0,15]); closed pose maps them to
    # definition space x∈[10,25]. Hinge-left local corner (15,0,0) —
    # definition x=25 — must stay exactly fixed.
    assert_close point_at(15.0, 0.0, 0.0).transform(posed), point_at(25.0, 1.0, 0.0),
                 'bisagra izquierda debe quedar fija'
    assert_close point_at(15.0, 0.0, 10.0).transform(posed), point_at(25.0, 1.0, 10.0),
                 'arista superior de bisagra fija'
    # Free edge local (0,0,0) — definition x=10 — sweeps toward +Y (out).
    free = point_at(0.0, 0.0, 0.0).transform(posed)
    assert_operator free.y, :>, 1.0, 'borde libre debe salir hacia +Y'
  end

  def test_open_right_hinges_origin_edge_and_sweeps_outward
    adapter.apply_motion('slot-0', 1.0, nil, side: 'right')
    posed = @door.transformation

    # Hinge-right local corner (0,0,0) — definition x=10, the origin
    # edge — stays fixed.
    assert_close point_at(0.0, 0.0, 0.0).transform(posed), point_at(10.0, 1.0, 0.0), 'bisagra derecha debe quedar fija'
    # Free edge local (15,0,0) — definition x=25 — sweeps toward +Y.
    free = point_at(15.0, 0.0, 0.0).transform(posed)
    assert_operator free.y, :>, 1.0, 'borde libre debe salir hacia +Y'
  end

  def test_side_is_per_call_never_frozen_by_first_toggle
    a = adapter
    a.apply_motion('slot-0', 1.0, nil, side: 'left')
    a.apply_motion('slot-0', 0.0)
    # Second open with the OTHER side must hinge the other edge: the
    # origin-edge local corner stays fixed now.
    a.apply_motion('slot-0', 1.0, nil, side: 'right')
    posed = @door.transformation
    assert_close point_at(0.0, 0.0, 0.0).transform(posed), point_at(10.0, 1.0, 0.0),
                 'segundo toggle con right debe bisagrar en x=10'
  end

  def test_hardware_moves_solidary_and_close_restores_exactly
    adapter.apply_motion('slot-0', 1.0, nil, side: 'left')
    refute_equal @handle_closed.to_a, @handle.transformation.to_a
    refute_equal @hinge_closed.to_a, @hinge.transformation.to_a

    adapter.apply_motion('slot-0', 0.0)
    assert_equal @door_closed.to_a, @door.transformation.to_a
    assert_equal @handle_closed.to_a, @handle.transformation.to_a
    assert_equal @hinge_closed.to_a, @hinge.transformation.to_a
  end

  def test_zero_drift_after_repeated_open_close_cycles
    50.times do
      adapter.apply_motion('slot-0', 1.0, nil, side: 'left')
      adapter.apply_motion('slot-0', 0.0)
    end
    assert_equal @door_closed.to_a, @door.transformation.to_a
    assert_equal @handle_closed.to_a, @handle.transformation.to_a
  end

  def test_fixed_body_members_never_move_and_zero_drift_after_50_cycles
    # #1376: rigid member with actorMembership 'body' stays fixed to cabinet
    plate_closed = Geom::Transformation.translation(Geom::Vector3d.new(24.0, 0.5, 2.0))
    plate_fixed = FakeComponentInstance.new('plate-fixed', plate_closed)

    # Hardware mounted on door-1 only includes the moving member (@handle),
    # while plate_fixed belongs to body and is omitted from hardware_by_host
    a = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      motions, { 'door-1' => @door }, { 'door-1' => [@handle] }
    )

    50.times do
      a.apply_motion('slot-0', 1.0, nil, side: 'left')
      # During open: plate_fixed never moved
      assert_equal plate_closed.to_a, plate_fixed.transformation.to_a
      # While handle moved
      refute_equal @handle_closed.to_a, @handle.transformation.to_a

      a.apply_motion('slot-0', 0.0)
    end

    assert_equal @door_closed.to_a, @door.transformation.to_a
    assert_equal @handle_closed.to_a, @handle.transformation.to_a
    assert_equal plate_closed.to_a, plate_fixed.transformation.to_a
  end

  def test_two_instances_of_same_recipe_membership_does_not_interfere
    door_b_closed = Geom::Transformation.translation(Geom::Vector3d.new(10.0, 1.0, 300.0))
    door_b = FakeComponentInstance.new('door-2', door_b_closed, 15.0)
    handle_b_closed = Geom::Transformation.translation(Geom::Vector3d.new(12.0, 1.5, 305.0))
    handle_b = FakeComponentInstance.new('handle-2', handle_b_closed)

    two_motions = motions + [{
      'id' => 'slot-1',
      'doorSlotIndex' => 1,
      'componentInstanceIds' => ['door-2'],
      'motion' => { 'kind' => 'rotate', 'openAngleDeg' => 90.0 }
    }]

    a = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      two_motions,
      { 'door-1' => @door, 'door-2' => door_b },
      { 'door-1' => [@handle], 'door-2' => [handle_b] }
    )

    # Move only slot-0 (door A)
    a.apply_motion('slot-0', 1.0, nil, side: 'left')

    # Door A moved
    refute_equal @door_closed.to_a, @door.transformation.to_a
    refute_equal @handle_closed.to_a, @handle.transformation.to_a

    # Door B completely unmoved
    assert_equal door_b_closed.to_a, door_b.transformation.to_a
    assert_equal handle_b_closed.to_a, handle_b.transformation.to_a
  end

  def test_close_all_restores_all_actors
    a = adapter
    a.apply_motion('slot-0', 1.0, nil, side: 'left')
    assert a.open?('slot-0')

    a.close_all
    refute a.open?('slot-0')
    assert_equal @door_closed.to_a, @door.transformation.to_a
    assert_equal @handle_closed.to_a, @handle.transformation.to_a
  end

  # #1717 — the pose lives in the model: an adapter built over actors that an
  # earlier session left open (the SKP was saved and reopened) reads them
  # open, closes them to the exact canonical pose, and the next open starts
  # from the closed pose — never a second turn on an already open door.
  def test_a_fresh_adapter_reads_the_pose_saved_in_the_model
    adapter.apply_motion('slot-0', 1.0, nil, side: 'left')
    open_pose = @door.transformation.to_a

    reopened = build_adapter
    assert reopened.open?('slot-0'), 'una puerta guardada abierta se lee abierta tras reabrir'

    reopened.toggle_motion('slot-0', 'left')
    refute reopened.open?('slot-0')
    assert_equal @door_closed.to_a, @door.transformation.to_a, 'cierra en la pose cerrada exacta'
    assert_equal @handle_closed.to_a, @handle.transformation.to_a
    assert_equal @hinge_closed.to_a, @hinge.transformation.to_a

    reopened.toggle_motion('slot-0', 'left')
    assert reopened.open?('slot-0')
    assert_equal open_pose, @door.transformation.to_a, 'el Abrir siguiente parte de la pose cerrada'
  end

  def test_opening_records_every_moved_entity_and_closing_removes_the_record
    adapter.apply_motion('slot-0', 1.0, nil, side: 'left')

    [@door, @handle, @hinge].each { |entity| assert PoseStore.open?(entity) }
    assert_equal @door_closed.to_a, PoseStore.closed_transform(@door).to_a,
                 'el transform cerrado sobrevive el round-trip del registro sin pérdida'

    adapter.apply_motion('slot-0', 0.0)

    [@door, @handle, @hinge].each do |entity|
      refute PoseStore.open?(entity)
      assert_nil PoseStore.closed_transform(entity)
      assert_nil entity.get_attribute(PoseStore::DICTIONARY, PoseStore::KEY)
    end
  end

  # #1717 — a corrupt or half record is NO record: the actor reads closed,
  # nothing raises, and a toggle over it is a plain open. A record with a
  # progress but without its closed pose would read open with no way back.
  def test_a_corrupt_record_reads_closed
    closed_pose = @door_closed.to_a
    corrupt_records = [
      '{not-json',
      '[1, 2]',
      '{"progress":"abierto"}',
      '{"progress":true}',
      '{"progress":[1]}',
      '{"progress":null}',
      '{"progress":1,"closedTransform":[1, 2, 3]}',
      '{"progress":1,"closedTransform":"abierta"}',
      '{"progress":1e400,"closedTransform":[]}',
      '{"progress":1,"closedTransform":[1,1,1,Infinity,0,0,0,0,0,0,0,0,0,0,0,1]}',
      '{"progress":1,"closedTransform":[1e400,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}'
    ]
    corrupt_records.each do |raw|
      [@door, @handle, @hinge].each do |entity|
        entity.set_attribute(PoseStore::DICTIONARY, PoseStore::KEY, raw)
        assert_nil PoseStore.closed_transform(entity), raw
        refute PoseStore.recorded?(entity), raw
      end
      refute adapter.open?('slot-0'), raw
    end

    assert adapter.toggle_motion('slot-0', 'left'), 'sobre un registro corrupto el toggle abre, sin levantar'
    refute_equal closed_pose, @door.transformation.to_a
    assert adapter.open?('slot-0')
  end

  # #1717 — «Cerrar todas» sweeps the whole model: an actor without a record
  # is already closed and must not be rewritten.
  def test_close_all_touches_only_recorded_actors
    untouched = WriteCountingDoor.new('door-2', Geom::Transformation.translation(Geom::Vector3d.new(10.0, 1.0, 300.0)))
    opened = WriteCountingDoor.new('door-3', Geom::Transformation.translation(Geom::Vector3d.new(10.0, 1.0, 600.0)))
    two_motions = [
      { 'id' => 'slot-0', 'doorSlotIndex' => 0, 'componentInstanceIds' => ['door-2'],
        'motion' => { 'kind' => 'rotate', 'openAngleDeg' => 90.0 } },
      { 'id' => 'slot-1', 'doorSlotIndex' => 1, 'componentInstanceIds' => ['door-3'],
        'motion' => { 'kind' => 'rotate', 'openAngleDeg' => 90.0 } }
    ]
    a = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      two_motions, { 'door-2' => untouched, 'door-3' => opened }, {}
    )
    a.apply_motion('slot-1', 1.0, nil, side: 'left')
    opened_pose = opened.transformation.to_a
    assert_equal 1, opened.transform_writes.length, 'precondición: el actor abierto recibió su pose'

    a.close_all

    assert_empty untouched.transform_writes, 'un actor sin registro no se reescribe'
    assert_equal 2, opened.transform_writes.length, 'el actor abierto recibe exactamente su pose cerrada'
    refute_equal opened_pose, opened.transformation.to_a
    refute a.open?('slot-1')
  end

  # A host failure isolated mid-actor can leave mounted hardware behind with
  # its record while the front already lost its own: the next sweep must
  # still bring that hardware back.
  def test_close_all_restores_hardware_left_behind_with_its_record
    hinge = WriteCountingDoor.new('hinge-1', @hinge_closed)
    front = WriteCountingDoor.new('door-1', @door_closed)
    PoseStore.write(hinge, 1.0, @hinge_closed)
    hinge.transformation = Geom::Transformation.translation(Geom::Vector3d.new(30.0, 5.0, 2.0))
    a = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      motions, { 'door-1' => front }, { 'door-1' => [hinge] }
    )

    a.close_all

    assert_equal @hinge_closed.to_a, hinge.transformation.to_a, 'el herraje desplazado vuelve a su pose cerrada'
    assert_equal 2, hinge.transform_writes.length, 'su pose abierta, y luego exactamente su pose cerrada'
    refute PoseStore.recorded?(hinge)
  end

  # #1717 — a drawer saved open is read open after reopen and closes to the
  # exact pose, its handle included.
  def test_a_fresh_adapter_reads_a_drawer_saved_open
    front_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 590.0 / 25.4, 2.0))
    front = FakeComponentInstance.new('drawer-front-1', front_closed)
    handle_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 605.0 / 25.4, 2.0))
    handle = FakeComponentInstance.new('handle-drawer-1', handle_closed)
    drawer_motion = [{
      'id' => 'drawer-slot-0',
      'doorSlotIndex' => 0,
      'componentInstanceIds' => ['drawer-front-1'],
      'motion' => { 'kind' => 'translate', 'distanceMm' => 400.0 }
    }]
    build = lambda do
      Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
        drawer_motion, { 'drawer-front-1' => front }, { 'drawer-front-1' => [handle] }
      )
    end
    build.call.apply_motion('drawer-slot-0', 1.0)

    reopened = build.call
    assert reopened.open?('drawer-slot-0'), 'un cajón guardado abierto se lee abierto tras reabrir'

    reopened.toggle_motion('drawer-slot-0')
    assert_equal front_closed.to_a, front.transformation.to_a
    assert_equal handle_closed.to_a, handle.transformation.to_a
  end

  # #1377 Slice 1 — Drawer translate motion moves the entire sub-assembly forward (+Y)
  # by distanceMm (400 mm), leaves fixed body rails stationary, and restores exactly.
  def test_translate_motion_moves_drawer_subassembly_forward_along_y
    front_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 590.0 / 25.4, 2.0))
    front = FakeComponentInstance.new('drawer-front-1', front_closed)

    box_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 90.0 / 25.4, 2.0))
    box = FakeComponentInstance.new('drawer-box-1', box_closed)

    handle_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 605.0 / 25.4, 2.0))
    handle = FakeComponentInstance.new('handle-drawer-1', handle_closed)

    rail_mov_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.5, 90.0 / 25.4, 2.0))
    rail_mov = FakeComponentInstance.new('rail-mov-1', rail_mov_closed)

    rail_fix_closed = Geom::Transformation.translation(Geom::Vector3d.new(0.5, 90.0 / 25.4, 2.0))
    rail_fix = FakeComponentInstance.new('rail-fix-1', rail_fix_closed)

    drawer_motion = [{
      'id' => 'drawer-slot-0',
      'doorSlotIndex' => 0,
      'componentInstanceIds' => %w[drawer-front-1 drawer-box-1],
      'motion' => {
        'kind' => 'translate',
        'distanceMm' => 400.0,
        'axisLocal' => { 'x' => 0, 'y' => 1, 'z' => 0 }
      }
    }]

    adapter = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      drawer_motion,
      { 'drawer-front-1' => front, 'drawer-box-1' => box },
      { 'drawer-front-1' => [handle, rail_mov] }
    )

    # 1. Open drawer
    adapter.apply_motion('drawer-slot-0', 1.0)
    assert adapter.open?('drawer-slot-0')

    dy_inches = 400.0 / 25.4
    # All moving parts translated forward (+Y) by 400 mm
    assert_in_delta (590.0 / 25.4) + dy_inches, front.transformation.origin.y, 1e-4,
                    'frente debe avanzar +400mm en Y'
    assert_in_delta (90.0 / 25.4) + dy_inches, box.transformation.origin.y, 1e-4,
                    'caja debe avanzar +400mm en Y'
    assert_in_delta (605.0 / 25.4) + dy_inches, handle.transformation.origin.y, 1e-4,
                    'jaladera debe avanzar +400mm en Y'
    assert_in_delta (90.0 / 25.4) + dy_inches, rail_mov.transformation.origin.y, 1e-4,
                    'riel móvil debe avanzar +400mm en Y'

    # Fixed rail never moved
    assert_equal rail_fix_closed.to_a, rail_fix.transformation.to_a

    # 2. Close drawer — restores exact canonical closed transforms
    adapter.apply_motion('drawer-slot-0', 0.0)
    refute adapter.open?('drawer-slot-0')
    assert_equal front_closed.to_a, front.transformation.to_a
    assert_equal box_closed.to_a, box.transformation.to_a
    assert_equal handle_closed.to_a, handle.transformation.to_a
    assert_equal rail_mov_closed.to_a, rail_mov.transformation.to_a
  end

  def test_drawer_50_cycles_zero_drift
    front_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 590.0 / 25.4, 2.0))
    front = FakeComponentInstance.new('drawer-front-1', front_closed)

    drawer_motion = [{
      'id' => 'drawer-slot-0',
      'doorSlotIndex' => 0,
      'componentInstanceIds' => ['drawer-front-1'],
      'motion' => { 'kind' => 'translate', 'distanceMm' => 400.0 }
    }]

    adapter = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      drawer_motion, { 'drawer-front-1' => front }
    )

    50.times do
      adapter.apply_motion('drawer-slot-0', 1.0)
      adapter.apply_motion('drawer-slot-0', 0.0)
    end

    assert_equal front_closed.to_a, front.transformation.to_a
  end

  def test_multiple_drawers_move_independently
    front0_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 590.0 / 25.4, 2.0))
    front0 = FakeComponentInstance.new('f-0', front0_closed)

    front1_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 590.0 / 25.4, 300.0 / 25.4))
    front1 = FakeComponentInstance.new('f-1', front1_closed)

    front2_closed = Geom::Transformation.translation(Geom::Vector3d.new(1.0, 590.0 / 25.4, 500.0 / 25.4))
    front2 = FakeComponentInstance.new('f-2', front2_closed)

    motions = [
      { 'id' => 'drawer-slot-0', 'doorSlotIndex' => 0, 'componentInstanceIds' => ['f-0'],
        'motion' => { 'kind' => 'translate', 'distanceMm' => 400.0 } },
      { 'id' => 'drawer-slot-1', 'doorSlotIndex' => 1, 'componentInstanceIds' => ['f-1'],
        'motion' => { 'kind' => 'translate', 'distanceMm' => 400.0 } },
      { 'id' => 'drawer-slot-2', 'doorSlotIndex' => 2, 'componentInstanceIds' => ['f-2'],
        'motion' => { 'kind' => 'translate', 'distanceMm' => 400.0 } }
    ]

    adapter = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
      motions, { 'f-0' => front0, 'f-1' => front1, 'f-2' => front2 }
    )

    # Open only drawer 0
    adapter.apply_motion('drawer-slot-0', 1.0)
    assert adapter.open?('drawer-slot-0')
    refute adapter.open?('drawer-slot-1')
    refute adapter.open?('drawer-slot-2')

    refute_equal front0_closed.to_a, front0.transformation.to_a
    assert_equal front1_closed.to_a, front1.transformation.to_a
    assert_equal front2_closed.to_a, front2.transformation.to_a

    # Open drawer 1 (both 0 and 1 open, 2 closed)
    adapter.apply_motion('drawer-slot-1', 1.0)
    assert adapter.open?('drawer-slot-0')
    assert adapter.open?('drawer-slot-1')
    refute adapter.open?('drawer-slot-2')
    refute_equal front1_closed.to_a, front1.transformation.to_a
    assert_equal front2_closed.to_a, front2.transformation.to_a

    # Close drawer 0 (only 1 open)
    adapter.apply_motion('drawer-slot-0', 0.0)
    refute adapter.open?('drawer-slot-0')
    assert adapter.open?('drawer-slot-1')
    refute adapter.open?('drawer-slot-2')
    assert_equal front0_closed.to_a, front0.transformation.to_a
    refute_equal front1_closed.to_a, front1.transformation.to_a

    # Open drawer 2
    adapter.apply_motion('drawer-slot-2', 1.0)
    assert adapter.open?('drawer-slot-2')
    refute_equal front2_closed.to_a, front2.transformation.to_a
  end
end

# #1575: bounds-bearing fakes — real doors/hinges expose bounds, so the
# adapter may resolve the pivot from the mounted hardware's world side.
class BoundedDoor
  attr_accessor :transformation, :persistent_id
  attr_reader :bounds

  def initialize(persistent_id, transformation, min_x, max_x)
    @persistent_id = persistent_id
    @transformation = transformation
    @bounds = Geom::BoundingBox.new(max_x - min_x)
    @bounds.min = Geom::Point3d.new(min_x, 1.0, 0.0)
    @bounds.max = Geom::Point3d.new(max_x, 1.0, 10.0)
    @definition_bounds = Geom::BoundingBox.new(max_x - min_x)
  end

  def definition
    Struct.new(:bounds).new(@definition_bounds)
  end
end

class BoundedHardware
  attr_accessor :transformation, :persistent_id
  attr_reader :bounds

  def initialize(persistent_id, transformation, center_x)
    @persistent_id = persistent_id
    @transformation = transformation
    @bounds = Struct.new(:center).new(Geom::Point3d.new(center_x, 0.0, 0.0))
  end
end

# #1575: the pivot is a WORLD fact — with mounted hinges present the door
# swings on ITS hinge edge regardless of the side string the card sent
# (after the mirror the slot labels can't describe world edges).
def test_pivot_follows_mounted_hinges_over_the_side_string
  door = BoundedDoor.new('door-b', @door_closed, 10.0, 25.0)
  hinge_hi = BoundedHardware.new('hinge-hi', @hinge_closed, 24.0)
  a = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
    motions, { 'door-1' => door }, { 'door-1' => [hinge_hi] }
  )

  # The card says 'right' (slot convention); the hinges sit at the MAX-X
  # edge, so the door MUST hinge there anyway.
  a.apply_motion('slot-0', 1.0, nil, side: 'right')
  assert_close point_at(15.0, 0.0, 0.0).transform(door.transformation), point_at(25.0, 1.0, 0.0),
               'bisagras al borde MAX-X ⇒ pivota MAX-X aunque el side string diga right'
  free = point_at(0.0, 0.0, 0.0).transform(door.transformation)
  assert_operator free.y, :>, 1.0, 'borde libre sale hacia +Y'
end

def test_pivot_follows_hinges_clustered_at_min_x
  door = BoundedDoor.new('door-b2', @door_closed, 10.0, 25.0)
  hinge_lo = BoundedHardware.new('hinge-lo', @hinge_closed, 11.0)
  a = Granete::SketchUpExtension::Motion::PresentationMotionAdapter.new(
    motions, { 'door-1' => door }, { 'door-1' => [hinge_lo] }
  )

  a.apply_motion('slot-0', 1.0, nil, side: 'left')
  assert_close point_at(0.0, 0.0, 0.0).transform(door.transformation), point_at(10.0, 1.0, 0.0),
               'bisagras al borde MIN-X ⇒ pivota MIN-X aunque el side string diga left'
  free = point_at(15.0, 0.0, 0.0).transform(door.transformation)
  assert_operator free.y, :>, 1.0, 'borre libre sale hacia +Y'
end

def test_without_bounds_bearing_hardware_the_side_string_still_governs
  # The pre-#1575 fakes expose no #bounds: the fallback keeps the old
  # convention (side 'left' pivots the MAX-X edge) — legacy payloads and
  # stub environments never lose their motion.
  adapter.apply_motion('slot-0', 1.0, nil, side: 'left')
  assert_close point_at(15.0, 0.0, 0.0).transform(@door.transformation), point_at(25.0, 1.0, 0.0),
               'sin bisagras legibles, la convención por side-string se mantiene'
end
