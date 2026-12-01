# frozen_string_literal: true

require 'json'
require 'testup/testcase'

# Host smoke for #1669 PS-6: the INSTALLED extension's «Granete: dibujar
# muros» builds real native wall groups (granete_room dictionary, stable ids)
# one undo step per wall, the L fixture drawn on the real host serializes to
# the PS-1 golden ± 0.5 mm, and the walls never enter the managed manifest.
# The server-side rules (validation, frozen with the revision, plan
# precedence, negative boundary) are pinned by the Go tests.
module Granete
  module SketchUpExtension
    class TC_RoomWallsSmoke < TestUp::TestCase
      EXPECTED_NAME = 'Granete for SketchUp'
      REPOSITORY_ROOT = File.expand_path('../../../..', __dir__)
      FIXTURE = File.join(REPOSITORY_ROOT, 'contracts', 'fixtures', 'planScene.contract.json')
      PROJECT_ID = '41000000-0000-0000-0000-000000000001'
      DESIGN_ID = '52000000-0000-0000-0000-000000000001'

      def self.installed_extension
        Sketchup.extensions.to_a.find { |extension| extension.name == EXPECTED_NAME }
      end

      def setup
        extension = self.class.installed_extension
        flunk 'Install the Granete for SketchUp RBZ before running the host smoke' unless extension
        flunk 'Enable the installed extension and restart SketchUp before the host smoke' unless extension.loaded?
        Sketchup.file_new
      end

      def teardown
        Sketchup.file_new
      end

      def model
        Sketchup.active_model
      end

      def wall_groups
        model.entities.grep(Sketchup::Group).select { |group| RoomWalls.wall?(group) }
      end

      def golden_l
        JSON.parse(File.read(FIXTURE))['valid'].find { |tc| tc['name'] == 'L' }['scene']['roomGeometry']
      end

      def test_tool_draws_native_walls_one_undo_per_wall
        tool = Tools::RoomWallTool.new(model: model)
        model.select_tool(tool)
        [[0, 0], [3000, 0], [3000, 2400]].each { |point| tool.commit_point(point) }

        assert_equal 2, wall_groups.size, 'two clicks after the first build two walls'
        ids = wall_groups.map { |group| group.get_attribute(RoomWalls::DICTIONARY, 'wall_id') }
        assert_equal ids.uniq, ids, 'every wall carries its own generated id'
        wall_groups.each do |group|
          refute group.get_attribute('com.granete.sketchup_extension', 'furniture_instance_id'),
                 'a wall is never a FurnitureInstance'
          assert_operator group.bounds.depth, :>, 0, 'the wall is pulled up to its height'
        end

        Sketchup.undo
        assert_equal 1, wall_groups.size, 'one undo removes exactly one wall'
        model.select_tool(nil)
      end

      def test_l_fixture_drawn_on_the_host_equals_the_golden
        space = golden_l['spaces'].first
        model.start_operation('L golden', true)
        space['walls'].each do |wall|
          RoomWalls.create_wall(model.entities, start_mm: wall['start'], end_mm: wall['end'],
                                                thickness_mm: wall['thicknessMm'], height_mm: wall['heightMm'],
                                                space_id: space['spaceId'], space_name: space['name'],
                                                id_generator: -> { wall['wallId'] })
        end
        model.commit_operation

        drawn = RoomWalls.for_model(model)['spaces'].first
        space['walls'].each do |expected|
          got = drawn['walls'].find { |wall| wall['wallId'] == expected['wallId'] }
          refute_nil got, "#{expected['wallId']} missing"
          %w[start end].each do |key|
            expected[key].zip(got[key]).each { |e, g| assert_in_delta e, g, 0.5, "#{expected['wallId']} #{key}" }
          end
        end
      end

      # #1674 PS-11: openings on the real host — one undo per opening, the
      # wall rebuilt around them, the golden openings round-trip.
      def test_opening_tool_adds_one_undoable_opening_and_rebuilds_the_wall
        model.start_operation('wall', true)
        wall = RoomWalls.create_wall(model.entities, start_mm: [0, 0], end_mm: [3600, 0], thickness_mm: 150,
                                                     height_mm: 2600, space_id: 's', space_name: 'Ambiente')
        model.commit_operation
        tool = Tools::RoomOpeningTool.new(model: model, kind: 'window')
        assert tool.add_to(wall, [1400, 0]), tool.last_status
        assert_equal 4, wall.entities.grep(Sketchup::Group).size, 'left, below, above and right of the window'
        Sketchup.undo
        assert_empty RoomWalls::Openings.read(wall), 'one undo removes exactly the opening'
      end

      def test_golden_openings_round_trip_on_the_host
        golden = JSON.parse(File.read(FIXTURE))['valid'].find { |tc| tc['name'].start_with?('L con isla') }['scene']
        space = golden['roomGeometry']['spaces'].find { |s| s['spaceId'] == 'space-cocina' }
        model.start_operation('golden', true)
        groups = space['walls'].to_h do |w|
          [w['wallId'], RoomWalls.create_wall(model.entities, start_mm: w['start'], end_mm: w['end'],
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
          RoomWalls::Openings.add(groups[o['wallId']], point_mm: click, kind: o['kind'], width_mm: o['widthMm'],
                                                       height_mm: o['heightMm'], sill_mm: o['sillMm'],
                                                       id_generator: -> { o['openingId'] })
        end
        model.commit_operation
        drawn = RoomWalls.for_model(model)['spaces'].first['openings']
        space['openings'].each do |want|
          have = drawn.find { |o| o['openingId'] == want['openingId'] }
          refute_nil have
          %w[offsetMm widthMm heightMm sillMm].each { |k| assert_in_delta want[k], have[k], 0.5 }
        end
      end

      def test_walls_never_enter_the_managed_manifest
        Connection::ModelBinding::Store.new(model).write!(
          Connection::ModelBinding::Binding.new(project_id: PROJECT_ID, design_id: DESIGN_ID, base_revision_id: nil)
        )
        tool = Tools::RoomWallTool.new(model: model)
        [[0, 0], [2000, 0]].each { |point| tool.commit_point(point) }

        manifest = Connection::DesignPublish::ManifestBuilder.build(
          model, Connection::ModelBinding::Store.new(model).read, Metadata::Store.new(model),
          sketchup_version: Sketchup.version, plugin_version: EXTENSION_VERSION
        )
        assert_empty manifest['items'], 'walls must never become manifest items'
        refute_includes JSON.generate(manifest), 'granete_room'
      end
    end
  end
end
