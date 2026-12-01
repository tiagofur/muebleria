# frozen_string_literal: true

require 'json'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/logging'
require_relative '../../src/granete_for_sketchup/model/room_walls'
require_relative '../../src/granete_for_sketchup/tools/room_wall_chain'
require_relative '../../src/granete_for_sketchup/tools/room_wall_tool'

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
    face = group.entities.faces.first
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
