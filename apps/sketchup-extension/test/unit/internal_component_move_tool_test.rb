# frozen_string_literal: true

require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/tools/screen_label'
require_relative '../../src/granete_for_sketchup/tools/internal_component_move_tool'

# #467 final cleanup: the viewport gesture commits ONLY on the axis Granete
# published (authoringCapability.axis → explicit index mapping), fails closed
# on an invalid/missing axis before the tool exists, and Esc never produces a
# semantic commit.
class InternalComponentMoveToolTest < Minitest::Test
  def build_tool(axis, base = [10.0, 20.0, 30.0])
    commits = []
    tool = Granete::SketchUpExtension::Tools::InternalComponentMoveTool.new(
      furniture: Object.new, child: nil, base_translation_mm: base,
      authoring_axis: axis
    ) { |translation| commits << translation }
    [tool, commits]
  end

  def test_commit_modifies_only_the_published_axis
    cases = {
      'x' => [15.0, 20.0, 30.0],
      'y' => [10.0, 25.0, 30.0],
      'z' => [10.0, 20.0, 35.0]
    }
    cases.each do |axis, expected|
      tool, commits = build_tool(axis)
      tool.instance_variable_set(:@delta_mm, 5.0)
      tool.send(:commit)
      assert_equal 1, commits.length, "axis #{axis} commits exactly once"
      assert_equal expected, commits.first, "axis #{axis} changes only its own component"
    end
  end

  def test_invalid_or_missing_axis_fails_closed_before_the_tool_starts
    assert_raises(ArgumentError) { build_tool('w') }
    assert_raises(ArgumentError) { build_tool(nil) }
  end

  def test_cancel_commits_nothing_and_disables_the_tool
    tool, commits = build_tool('z')
    tool.instance_variable_set(:@delta_mm, 5.0)
    tool.onCancel(nil, Object.new)
    assert_empty commits, 'Esc never produces a semantic commit'
    tool.send(:commit)
    assert_empty commits, 'a cancelled tool cannot commit afterwards'
  end

  # --- host geometry ---------------------------------------------------------

  View = Struct.new(:ray, :texts) do
    attr_writer :drawing_color, :line_width, :line_stipple

    def pickray(_screen_x, _screen_y) = ray
    def screen_coords(point) = Geom::Point3d.new(point.x + 1000, point.y + 1000, 9)
    def draw(_mode, points) = drawn << points
    def drawn = @drawn ||= []
    def draw_text(point, text, **) = texts << [point, text]
  end

  # A 2×2×2 inch component centered at (1,1,1) of a furniture turned 90° and
  # placed 100 inches away from the origin.
  def placed_tool(axis)
    commits = []
    turn = Geom::Transformation.rotation(Geom::Point3d.new(0, 0, 0), Geom::Vector3d.new(0, 0, 1), Math::PI / 2)
    placed = Geom::Transformation.translation(Geom::Vector3d.new(100, 0, 0)) * turn
    furniture = Struct.new(:transformation).new(placed)
    child = Struct.new(:bounds).new(Geom::BoundingBox.new(2.0, 2.0, 2.0))
    tool = Granete::SketchUpExtension::Tools::InternalComponentMoveTool.new(
      furniture: furniture, child: child, base_translation_mm: [0.0, 0.0, 0.0], authoring_axis: axis
    ) { |translation| commits << translation }
    [tool, commits]
  end

  # World center of the component: (99, 1, 1). Local X points to world +Y.
  def test_click_moves_to_the_axis_point_nearest_to_the_cursor
    tool, commits = placed_tool('x')
    # Looking down, 4 inches further along +Y and off the axis line: the ray
    # and the axis never cross.
    view = View.new([Geom::Point3d.new(97, 5, 50), Geom::Vector3d.new(0, 0, -1)], [])

    tool.onLButtonDown(0, 10, 10, view)

    assert_equal [[101.6, 0.0, 0.0]], commits
  end

  def test_looking_along_the_axis_keeps_the_last_position
    tool, = placed_tool('z')
    view = View.new([Geom::Point3d.new(99, 9, 6), Geom::Vector3d.new(0, -1, 0)], [])
    tool.onMouseMove(0, 1, 1, view)
    assert_in_delta 127.0, tool.instance_variable_get(:@delta_mm), 0.001

    view.ray = [Geom::Point3d.new(99, 1, 50), Geom::Vector3d.new(0, 0, -1)]
    tool.onMouseMove(0, 1, 1, view)
    assert_in_delta 127.0, tool.instance_variable_get(:@delta_mm), 0.001
  end

  def test_preview_is_drawn_where_the_furniture_really_is
    tool, = placed_tool('z')
    view = View.new([Geom::Point3d.new(99, 9, 6), Geom::Vector3d.new(0, -1, 0)], [])
    tool.onMouseMove(0, 1, 1, view)
    tool.draw(view)

    ghost, preview = view.drawn
    assert_equal([98, 100], ghost.map { |point| point.x.round }.minmax)
    assert_equal([0, 2], ghost.map { |point| point.z.round }.minmax)
    assert_equal([5, 7], preview.map { |point| point.z.round }.minmax)
    label_point, label = view.texts.first
    assert_operator label_point.x, :>, 1000, 'the label is placed in screen pixels'
    assert_equal 'Z 127.0 mm', label
  end

  def test_commit_is_single_shot
    tool, commits = build_tool('z')
    tool.instance_variable_set(:@delta_mm, 5.0)
    tool.send(:commit)
    tool.send(:commit)
    assert_equal 1, commits.length
  end
end
