# frozen_string_literal: true

require 'json'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/logging'
require_relative '../../src/granete_for_sketchup/model/room_walls'
require_relative '../../src/granete_for_sketchup/model/room_wall_placement'
require_relative '../../src/granete_for_sketchup/model/room_wall_openings'
require_relative '../../src/granete_for_sketchup/tools/room_wall_chain'
require_relative '../../src/granete_for_sketchup/tools/room_wall_tool'
require_relative '../../src/granete_for_sketchup/tools/room_opening_tool'

# #1669 PS-6 — «Granete: dibujar muros»: native wall groups with the
# `granete_room` dictionary and stable ids, the RoomGeometry serializer (the
# L fixture drawn here equals the PS-1 golden ± 0.5 mm), the chain/VCB rules
# and the tool's one-operation-per-wall, failure-safe build.
class RoomWallsTest < Minitest::Test
  RW = Granete::SketchUpExtension::RoomWalls
  Chain = Granete::SketchUpExtension::Tools::RoomWallChain
  Tool = Granete::SketchUpExtension::Tools::RoomWallTool
  FIXTURE = File.expand_path('../../../../contracts/fixtures/planScene.contract.json', __dir__)

  def setup
    SketchupStub.reset!
    @model = SketchupStub::ModelStub.new
    @ids = (1..50).map { |n| format('5e000000-0000-4000-8000-%012d', n) }
  end

  def next_id
    -> { @ids.shift }
  end

  def wall_groups
    @model.entities.groups.select { |g| RW.wall?(g) }
  end

  # --- model ---------------------------------------------------------------

  def test_create_wall_is_a_native_group_with_its_dictionary_and_a_stable_generated_id
    group = RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [3000, 0], thickness_mm: 150, height_mm: 2600,
                                            space_id: 'sp-1', space_name: 'Cocina', id_generator: next_id)
    assert_kind_of Sketchup::Group, group
    assert RW.wall?(group)
    assert_equal '5e000000-0000-4000-8000-000000000001', group.get_attribute(RW::DICTIONARY, 'wall_id')
    assert_equal [3000.0, 0.0], group.get_attribute(RW::DICTIONARY, 'local_end_mm')
    # Without openings the wall is one solid block (a sub-group).
    assert_equal 1, group.entities.groups.size
    face = group.entities.groups.first.entities.faces.first
    # The thickness grows to the right of the drawn direction (room on the left) and the
    # face is pulled up (+Z normal).
    ys = face.points.map { |p| RW.to_mm(p.y).round }
    assert_equal [0, 0, -150, -150], ys
    assert_operator face.normal.z, :>, 0
  end

  def test_create_wall_refuses_bad_input_before_touching_the_model
    assert_raises(ArgumentError) do
      RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [0, 0], thickness_mm: 150, height_mm: 2600,
                                      space_id: 's', space_name: 'A', id_generator: next_id)
    end
    assert_raises(ArgumentError) do
      RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [1000, 0], thickness_mm: 0, height_mm: 2600,
                                      space_id: 's', space_name: 'A', id_generator: next_id)
    end
    assert_empty @model.entities.groups
  end

  def test_the_l_fixture_drawn_here_equals_the_golden_within_half_a_millimetre
    golden = JSON.parse(File.read(FIXTURE))['valid'].find { |tc| tc['name'] == 'L' }['scene']['roomGeometry']
    space = golden['spaces'].first
    space['walls'].each do |wall|
      RW.create_wall(@model.entities, start_mm: wall['start'], end_mm: wall['end'],
                                      thickness_mm: wall['thicknessMm'], height_mm: wall['heightMm'],
                                      space_id: space['spaceId'], space_name: space['name'],
                                      id_generator: -> { wall['wallId'] })
    end
    geometry = RW.room_geometry(RW.read_walls(@model.entities), captured_at: '2026-12-01T12:00:00Z')
    drawn = geometry['spaces'].first
    assert_equal space['spaceId'], drawn['spaceId']
    assert_equal(space['walls'].map { |w| w['wallId'] }.sort, drawn['walls'].map { |w| w['wallId'] })
    space['walls'].each do |expected|
      got = drawn['walls'].find { |w| w['wallId'] == expected['wallId'] }
      %w[start end].each do |key|
        expected[key].zip(got[key]).each do |want, have|
          assert_in_delta want, have, 0.5, "#{expected['wallId']} #{key}"
        end
      end
      assert_in_delta expected['thicknessMm'], got['thicknessMm'], 0.5
      assert_in_delta expected['heightMm'], got['heightMm'], 0.5
      assert_equal 'left', got['faceSide']
    end
    assert_equal({ 'source' => 'sketchup', 'measureIntent' => 'preliminary', 'capturedAt' => '2026-12-01T12:00:00Z' },
                 geometry['provenance'])
    refute geometry['provenance'].key?('revisionRef'), 'the revision does not exist yet: the server stamps it'
  end

  def test_moving_a_wall_group_moves_its_geometry_and_keeps_its_identity
    group = RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [1000, 0], thickness_mm: 100, height_mm: 2400,
                                            space_id: 's', space_name: 'A', id_generator: next_id)
    group.transformation = Geom::Transformation.translation(Geom::Vector3d.new(RW.to_inches(500), RW.to_inches(250), 0))
    wall = RW.read_walls(@model.entities).first
    assert_equal [500.0, 250.0], wall.start_mm
    assert_equal [1500.0, 250.0], wall.end_mm
    assert_equal '5e000000-0000-4000-8000-000000000001', wall.wall_id
  end

  def test_a_wall_changed_with_the_scale_tool_publishes_the_size_it_shows
    group = RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [0, 1000], thickness_mm: 100, height_mm: 2400,
                                            space_id: 's', space_name: 'A', id_generator: next_id)
    # Drawn along Y: X is its thickness.
    group.transformation = Geom::Transformation.scaling(1.5, 3, 1.25)
    wall = RW.for_model(@model)['spaces'].first['walls'].first
    assert_equal [0.0, 3000.0], wall['end']
    assert_equal 150.0, wall['thicknessMm']
    assert_equal 3000.0, wall['heightMm']
    assert_equal 'left', wall['faceSide']
  end

  def test_a_mirrored_wall_keeps_its_thickness_on_the_side_it_shows
    group = RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [1000, 0], thickness_mm: 100, height_mm: 2400,
                                            space_id: 's', space_name: 'A', id_generator: next_id)
    group.transformation = Geom::Transformation.scaling(-1, 1, 1)
    wall = RW.for_model(@model)['spaces'].first['walls'].first
    assert_equal [-1000.0, 0.0], wall['end']
    assert_equal 'right', wall['faceSide']
    assert_equal 100.0, wall['thicknessMm']
  end

  def test_a_turned_wall_keeps_its_exact_stored_size
    group = RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [1000, 0], thickness_mm: 100.04, height_mm: 2400,
                                            space_id: 's', space_name: 'A', id_generator: next_id)
    group.transformation = Geom::Transformation.rotation(Geom::Point3d.new(1, 2, 0), Geom::Vector3d.new(0, 0, 1), 0.7)
    wall = RW.for_model(@model)['spaces'].first['walls'].first
    assert_equal [100.04, 2400.0, 'left'], wall.values_at('thicknessMm', 'heightMm', 'faceSide')
  end

  def test_no_walls_means_publish_without_walls
    assert_nil RW.for_model(@model)
    assert_equal 'none', RW.fingerprint(nil)
  end

  def test_a_copied_wall_blocks_publication_instead_of_guessing
    2.times do
      RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [1000, 0], thickness_mm: 100, height_mm: 2400,
                                      space_id: 's', space_name: 'A', id_generator: -> { 'same-id' })
    end
    error = assert_raises(RW::DuplicateWallError) { RW.for_model(@model) }
    assert_equal ['same-id'], error.wall_ids
    assert_match(/muros repetidos/, error.message)
  end

  def test_model_space_id_is_generated_once_and_kept
    first = RW.model_space(@model, id_generator: next_id)
    second = RW.model_space(@model, id_generator: next_id)
    assert_equal first, second
    assert_equal %w[5e000000-0000-4000-8000-000000000001 Ambiente], first
  end

  def test_fingerprint_follows_the_walls_not_the_capture_moment
    RW.create_wall(@model.entities, start_mm: [0, 0], end_mm: [1000, 0], thickness_mm: 100, height_mm: 2400,
                                    space_id: 's', space_name: 'A', id_generator: next_id)
    walls = RW.read_walls(@model.entities)
    a = RW.room_geometry(walls, captured_at: '2026-12-01T12:00:00Z')
    b = RW.room_geometry(walls, captured_at: '2026-12-02T08:00:00Z')
    assert_equal RW.fingerprint(a), RW.fingerprint(b)
    walls.first.end_mm = [1200.0, 0.0]
    refute_equal RW.fingerprint(a), RW.fingerprint(RW.room_geometry(walls, captured_at: 'x'))
  end

  # --- chain / VCB -----------------------------------------------------------

  def test_chain_builds_segments_and_closes_on_the_first_point
    chain = Chain.new(thickness_mm: 150, height_mm: 2600)
    assert_nil chain.add_point([0, 0])
    assert_equal [[0.0, 0.0], [3000.0, 0.0]], chain.add_point([3000, 0]).to_h.values_at(:start_mm, :end_mm)
    chain.add_point([3000, 2400])
    closing = chain.add_point([4, 6]) # within the close tolerance of the first point
    assert closing.closes
    assert_equal [0.0, 0.0], closing.end_mm
    assert chain.closed?
  end

  def test_chain_ignores_zero_length_clicks_and_never_closes_with_two_walls
    chain = Chain.new(thickness_mm: 150, height_mm: 2600)
    chain.add_point([0, 0])
    assert_nil chain.add_point([0.2, 0])
    segment = chain.add_point([5, 0])
    refute segment.closes, 'one wall back to its own start is not a room'
  end

  def test_vcb_grammar
    assert_equal [3000.0, nil, nil], Chain.parse_vcb('3000').to_h.values
    assert_equal [3000.0, 120.0, 2700.0], Chain.parse_vcb('3000;120;2700').to_h.values
    assert_equal [nil, 120.0, nil], Chain.parse_vcb(';120').to_h.values
    assert_equal [2500.5, nil, nil], Chain.parse_vcb('2500,5mm').to_h.values
    ['', 'abc', '3000;x', '-5', '1;2;3;4', ';;'].each { |bad| assert_nil Chain.parse_vcb(bad), bad.inspect }
  end

  def test_point_toward_places_the_typed_length_along_the_mouse
    chain = Chain.new(thickness_mm: 150, height_mm: 2600)
    chain.add_point([1000, 1000])
    assert_equal [1000.0, 3500.0], chain.point_toward([1000, 1200], 2500)
  end

  # --- tool ------------------------------------------------------------------

  def tool
    @tool ||= Tool.new(model: @model, id_generator: next_id)
  end

  def test_each_wall_is_one_operation_and_one_undo
    tool.commit_point([0, 0])
    tool.commit_point([3000, 0])
    tool.commit_point([3000, 2400])
    assert_equal 2, wall_groups.size
    assert_equal [[:start, 'Granete: dibujar muro', true], :commit] * 2, @model.operations
    SketchupStub.undo
    assert_equal 1, wall_groups.size, 'one undo removes exactly one wall'
    assert_equal [3000.0, 0.0], wall_groups.first.get_attribute(RW::DICTIONARY, 'local_end_mm')
  end

  def test_closing_the_room_resets_the_chain_for_the_next_one
    [[0, 0], [3000, 0], [3000, 2400], [0, 2400], [0, 0]].each { |p| tool.commit_point(p) }
    assert_equal 4, wall_groups.size
    refute tool.chain.started?
    assert_match(/Ambiente cerrado/, tool.last_status)
    ids = wall_groups.map { |g| g.get_attribute(RW::DICTIONARY, 'wall_id') }
    assert_equal ids.uniq, ids, 'every wall has its own id'
    spaces = wall_groups.map { |g| g.get_attribute(RW::DICTIONARY, 'space_id') }.uniq
    assert_equal 1, spaces.size, 'one SketchUp space (v1)'
  end

  def test_a_failed_build_aborts_and_leaves_no_half_wall
    failing = Tool.new(model: @model, id_generator: -> { raise 'boom' })
    failing.commit_point([0, 0])
    assert_nil failing.commit_point([1000, 0])
    assert_empty wall_groups
    assert_equal :abort, @model.operations.last
    assert_equal [[0.0, 0.0]], failing.chain.points, 'the failed point is forgotten'
    assert_match(/no se cambió nada/, failing.last_status)
  end

  def test_vcb_length_places_the_wall_along_the_mouse_and_sizes_apply_to_next_walls
    tool.commit_point([0, 0])
    tool.instance_variable_set(:@hover_mm, [10, 0])
    assert tool.onUserText('2500;120;2700', SketchupStub::ViewStub.new)
    group = wall_groups.first
    assert_equal [2500.0, 0.0], group.get_attribute(RW::DICTIONARY, 'local_end_mm')
    assert_equal 120.0, group.get_attribute(RW::DICTIONARY, 'thickness_mm')
    assert_equal 2700.0, group.get_attribute(RW::DICTIONARY, 'height_mm')
    refute tool.onUserText('nada', SketchupStub::ViewStub.new)
    assert_match(/largo;espesor;alto/, tool.last_status)
  end

  def test_escape_finishes_the_chain_then_leaves_the_tool
    tool.commit_point([0, 0])
    view = SketchupStub::ViewStub.new
    tool.onCancel(:escape, view)
    refute tool.chain.started?
    assert_empty @model.selected_tools
    tool.onCancel(:escape, view)
    assert_equal [nil], @model.selected_tools
  end
end

class RoomWallsIdTest < Minitest::Test
  def test_generated_ids_are_v4_uuids_and_distinct
    ids = Array.new(200) { Granete::SketchUpExtension::RoomWalls.generate_id }
    ids.each { |id| assert_match(/\A\h{8}-\h{4}-4\h{3}-[89ab]\h{3}-\h{12}\z/, id) }
    assert_equal ids.size, ids.uniq.size
  end
end

# #1674 PS-11 — windows, doors and passes on the walls: stored on the wall
# with stable ids, the wall rebuilt around them, serialized as openings[]
# (the fixture with openings drawn here equals the golden ± 0.5 mm), one
# operation per opening and a misfit never changes the wall.
class RoomWallOpeningsTest < Minitest::Test
  RW = Granete::SketchUpExtension::RoomWalls
  OP = Granete::SketchUpExtension::RoomWalls::Openings
  Tool = Granete::SketchUpExtension::Tools::RoomOpeningTool
  FIXTURE = File.expand_path('../../../../contracts/fixtures/planScene.contract.json', __dir__)

  def setup
    SketchupStub.reset!
    @model = SketchupStub::ModelStub.new
    @ids = (1..50).map { |n| format('5f000000-0000-4000-8000-%012d', n) }
  end

  def wall(from = [0, 0], to = [3600, 0], height: 2600)
    RW.create_wall(@model.entities, start_mm: from, end_mm: to, thickness_mm: 150, height_mm: height,
                                    space_id: 's', space_name: 'Cocina', id_generator: -> { @ids.shift })
  end

  def test_the_wall_is_rebuilt_around_its_openings
    group = wall
    OP.add(group, point_mm: [1400, 0], kind: 'window', width_mm: 1200, height_mm: 1200, sill_mm: 900,
                  id_generator: -> { 'w1' })
    # left of the window, below its sill, above its head, right of it
    assert_equal [[0.0, 800.0, 0.0, 2600.0], [800.0, 2000.0, 0.0, 900.0], [800.0, 2000.0, 2100.0, 2600.0],
                  [2000.0, 3600.0, 0.0, 2600.0]], OP.blocks(3600.0, 2600.0, OP.read(group))
    assert_equal 4, group.entities.groups.size
    door = OP.plan(RW.read_wall(group), OP.read(group), kind: 'door', center_mm: 3000, width_mm: 900,
                                                        height_mm: 2100, sill_mm: 0, id: 'd1')
    assert_equal 2550.0, door['offset_mm']
    over_door = OP.blocks(3600.0, 2600.0, [door]).select { |b| (b[0] - 2550.0).abs < 1e-6 }
    assert_equal [[2550.0, 3450.0, 2100.0, 2600.0]], over_door
  end

  def test_the_opening_is_centred_on_the_click_and_kept_inside_the_wall
    group = wall
    near_end = OP.add(group, point_mm: [3550, 40], kind: 'door', width_mm: 900, height_mm: 2100, sill_mm: 0,
                             id_generator: -> { 'd1' })
    assert_equal 2700.0, near_end['offset_mm'], 'clamped so the door ends at the wall end'
  end

  def test_a_misfit_raises_before_anything_changes
    group = wall
    before = group.entities.groups.size
    [
      { kind: 'window', width_mm: 4000, height_mm: 1000, sill_mm: 900 },
      { kind: 'door', width_mm: 900, height_mm: 2700, sill_mm: 0 },
      { kind: 'window', width_mm: 1000, height_mm: 0, sill_mm: 900 }
    ].each do |args|
      assert_raises(OP::DoesNotFitError) { OP.add(group, point_mm: [1800, 0], **args, id_generator: -> { 'x' }) }
    end
    OP.add(group, point_mm: [1800, 0], kind: 'window', width_mm: 1200, height_mm: 1200, sill_mm: 900,
                  id_generator: -> { 'w1' })
    error = assert_raises(OP::DoesNotFitError) do
      OP.add(group, point_mm: [2000, 0], kind: 'door', width_mm: 900, height_mm: 2100, sill_mm: 0,
                    id_generator: -> { 'd1' })
    end
    assert_match(/superpone/, error.message)
    assert_equal(['w1'], OP.read(group).map { |o| o['opening_id'] })
    refute_equal before, group.entities.groups.size # only the accepted window rebuilt the wall
  end

  def test_the_fixture_with_openings_drawn_here_equals_the_golden
    golden = JSON.parse(File.read(FIXTURE))['valid'].find { |tc| tc['name'].start_with?('L con isla') }['scene']
    golden['roomGeometry']['spaces'].each do |space|
      groups = space['walls'].to_h do |w|
        [w['wallId'], RW.create_wall(@model.entities, start_mm: w['start'], end_mm: w['end'],
                                                      thickness_mm: w['thicknessMm'], height_mm: w['heightMm'],
                                                      space_id: space['spaceId'], space_name: space['name'],
                                                      id_generator: -> { w['wallId'] })]
      end
      space['openings'].each do |o|
        w = space['walls'].find { |x| x['wallId'] == o['wallId'] }
        length = Math.hypot(w['end'][0] - w['start'][0], w['end'][1] - w['start'][1])
        t = (o['offsetMm'] + (o['widthMm'] / 2.0)) / length
        click = [w['start'][0] + ((w['end'][0] - w['start'][0]) * t),
                 w['start'][1] + ((w['end'][1] - w['start'][1]) * t)]
        OP.add(groups[o['wallId']], point_mm: click, kind: o['kind'], width_mm: o['widthMm'], height_mm: o['heightMm'],
                                    sill_mm: o['sillMm'], id_generator: -> { o['openingId'] })
      end
    end
    drawn = RW.for_model(@model)
    golden['roomGeometry']['spaces'].each do |space|
      got = drawn['spaces'].find { |s| s['spaceId'] == space['spaceId'] }
      assert_equal space['openings'].map { |o| o['openingId'] }.sort, got['openings'].map { |o| o['openingId'] }.sort
      space['openings'].each do |want|
        have = got['openings'].find { |o| o['openingId'] == want['openingId'] }
        assert_equal want['wallId'], have['wallId']
        assert_equal want['kind'], have['kind']
        %w[offsetMm widthMm heightMm sillMm].each do |k|
          assert_in_delta want[k], have[k], 0.5, "#{want['openingId']} #{k}"
        end
      end
    end
    assert_equal 3, drawn['spaces'].sum { |s| s['openings'].size }, 'window, door and pass'
  end

  def test_openings_move_with_their_wall
    group = wall
    OP.add(group, point_mm: [1400, 0], kind: 'window', width_mm: 1200, height_mm: 1200, sill_mm: 900,
                  id_generator: -> { 'w1' })
    group.transformation = Geom::Transformation.translation(Geom::Vector3d.new(RW.to_inches(500), 0, 0))
    opening = RW.for_model(@model)['spaces'].first['openings'].first
    assert_equal 800.0, opening['offsetMm'], 'the offset is measured from the wall start, rigid under moves'
  end

  def test_openings_of_a_scaled_wall_are_measured_as_shown
    group = wall
    OP.add(group, point_mm: [600, 0], kind: 'door', width_mm: 800, height_mm: 2000, sill_mm: 0,
                  id_generator: -> { 'd1' })
    group.transformation = Geom::Transformation.scaling(2, 1, 1.25)
    # The scaled wall is 7200 × 3250: a window typed 1200 × 1200 stays that size.
    OP.add(group, point_mm: [5000, 0], kind: 'window', width_mm: 1200, height_mm: 1200, sill_mm: 900,
                  id_generator: -> { 'w1' })
    door, window = RW.for_model(@model)['spaces'].first['openings']
    assert_equal([400.0, 1600.0, 2500.0, 0.0], door.values_at('offsetMm', 'widthMm', 'heightMm', 'sillMm'))
    assert_equal([4400.0, 1200.0, 1200.0, 900.0], window.values_at('offsetMm', 'widthMm', 'heightMm', 'sillMm'))
    assert_in_delta 2200.0, OP.read(group).last['offset_mm'], 0.01, 'stored in the frame of the wall as drawn'
  end

  def tool(kind = 'window')
    Tool.new(model: @model, kind: kind, id_generator: -> { @ids.shift })
  end

  def test_each_opening_is_one_operation_and_one_undo
    group = wall
    ops_before = @model.operations.size
    t = tool
    assert t.add_to(group, [1400, 0])
    assert_equal [[:start, 'Granete: agregar vano', true], :commit], @model.operations.drop(ops_before)
    assert_equal 1, OP.read(group).size
    SketchupStub.undo
    assert_empty OP.read(group), 'one undo removes exactly the opening'
    assert_match(/Ventana agregada/, t.last_status) # status is kept for the user
  end

  def test_a_misfit_in_the_tool_aborts_and_says_why
    group = wall([0, 0], [800, 0])
    t = tool('door')
    assert_nil t.add_to(group, [400, 0])
    assert_equal :abort, @model.operations.last
    assert_empty OP.read(group)
    assert_match(/más ancho que el muro/, t.last_status)
    assert_equal 1, group.entities.groups.size, 'the wall keeps its geometry'
  end

  def test_vcb_sets_width_height_and_sill_of_the_next_openings
    t = tool('pass')
    assert_equal [900.0, 900.0, 1050.0], [t.width_mm, t.height_mm, t.sill_mm]
    assert t.onUserText('1000;800;1100', SketchupStub::ViewStub.new)
    assert_equal [1000.0, 800.0, 1100.0], [t.width_mm, t.height_mm, t.sill_mm]
    refute t.onUserText('x', SketchupStub::ViewStub.new)
    t.add_to(wall, [1800, 0])
    assert_match(/Pasaje agregado/, t.last_status)
  end

  def test_clicking_elsewhere_than_a_wall_adds_nothing
    t = Tool.new(model: @model, kind: 'window', pick_helper_factory: -> { SketchupStub::PickHelperStub.new(nil) })
    t.onLButtonDown(0, 10, 10, SketchupStub::ViewStub.new)
    assert_match(/muro dibujado/, t.last_status)
    assert_empty @model.operations
  end

  def test_unknown_kind_is_refused
    assert_raises(ArgumentError) { Tool.new(model: @model, kind: 'garage') }
  end
end
