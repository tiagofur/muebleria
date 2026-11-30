# frozen_string_literal: true

require 'tmpdir'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/library/catalog_provider'
require_relative '../../src/granete_for_sketchup/library/layout_contract'
require_relative '../../src/granete_for_sketchup/assets/mount_frame'
require_relative '../../src/granete_for_sketchup/assets/asset_resolver'
require_relative '../../src/granete_for_sketchup/assets/hardware_asset_cache'
require_relative '../../src/granete_for_sketchup/assets/asset_loader'
require_relative '../../src/granete_for_sketchup/model/furniture_builder'
require_relative '../../src/granete_for_sketchup/metadata/store'
require_relative '../../src/granete_for_sketchup/metadata/assembly_height_labels'
require_relative '../../src/granete_for_sketchup/metadata/assembly_accessory_groups'

class AssemblyRuntimeTest < Minitest::Test
  MM = 1.0 / 25.4
  MountFrame = Granete::SketchUpExtension::Assets::MountFrame
  BasisData = MountFrame::BasisData
  MountFrameData = MountFrame::MountFrameData

  class FakeDownloader
    attr_accessor :fail_revision

    def initialize(canned_path = nil, paths_by_revision = {})
      @canned_path = canned_path
      @paths_by_revision = paths_by_revision
      @fail_revision = nil
    end

    def download_asset(asset_id:, revision_id:, sha256: nil, expected_bytes: nil, org_id: nil)
      _ = [asset_id, sha256, expected_bytes, org_id]
      return nil if @fail_revision && revision_id == @fail_revision

      @paths_by_revision[revision_id] || @canned_path
    end
  end

  def setup
    SketchupStub.reset!
    @model = Sketchup.active_model
    @store = Granete::SketchUpExtension::Metadata::Store.new(@model)
    @tmp_dir = Dir.mktmpdir('assembly_runtime_test')
    @cache = Granete::SketchUpExtension::Assets::HardwareAssetCache.new(cache_dir: @tmp_dir)

    @side_skp = File.join(@tmp_dir, 'side_panel.skp')
    File.binwrite(@side_skp, 'SKP DRAWER SIDE')

    @runner_skp = File.join(@tmp_dir, 'runner_500.skp')
    File.binwrite(@runner_skp, 'SKP DRAWER RUNNER')

    @downloader = FakeDownloader.new(
      nil,
      'rev-side-1' => @side_skp,
      'rev-runner-1' => @runner_skp
    )
    @asset_loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: @downloader,
      cache: @cache
    )
    @builder = Granete::SketchUpExtension::Model::FurnitureBuilder.new(
      metadata_store: @store,
      asset_loader: @asset_loader
    )
  end

  def teardown
    FileUtils.remove_entry(@tmp_dir) if @tmp_dir && File.directory?(@tmp_dir)
  end

  # #1633: heightLabel (altura de la bahía) se lee del layout; ausente o
  # vacío queda nil — nunca se inventa.
  def test_layout_assembly_height_label
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    assert_nil Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data).assemblies.first.height_label

    labeled = JSON.parse(JSON.generate(layout_data))
    labeled['assemblies'][0]['heightLabel'] = ' M '
    assert_equal 'M', Granete::SketchUpExtension::Library::LayoutContract.parse!(labeled).assemblies.first.height_label

    blank = JSON.parse(JSON.generate(layout_data))
    blank['assemblies'][0]['heightLabel'] = '  '
    assert_nil Granete::SketchUpExtension::Library::LayoutContract.parse!(blank).assemblies.first.height_label
  end

  # #1633: al materializar, la altura de cada bahía queda en la definición
  # del mueble (la lee el escáner de cajones del Inspector).
  def test_insert_records_bay_height_labels_on_the_furniture_definition
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    layout_data['assemblies'][0]['heightLabel'] = 'E'
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    result = @builder.insert_furniture(@model, { 'name' => 'Drawer Unit', 'furniture_definition_id' => 'f-def-1' },
                                       {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    labels = Granete::SketchUpExtension::Metadata::AssemblyHeightLabels.read(furniture.definition)
    assert_equal({ 'drawer-inst-1' => 'E' }, labels)
  end

  # #1583: los grupos de inserto de la bahía se leen del layout; ausentes =
  # ninguno; una forma inválida falla cerrado.
  def test_layout_assembly_accessory_group_codes
    contract = Granete::SketchUpExtension::Library::LayoutContract
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    assert_equal [], contract.parse!(layout_data).assemblies.first.accessory_group_codes

    with_groups = JSON.parse(JSON.generate(layout_data))
    with_groups['assemblies'][0]['accessoryGroupCodes'] = ['LATERAL_E']
    assert_equal ['LATERAL_E'], contract.parse!(with_groups).assemblies.first.accessory_group_codes

    [['LATERAL_E', ''], 'LATERAL_E', [3]].each do |bad|
      broken = JSON.parse(JSON.generate(layout_data))
      broken['assemblies'][0]['accessoryGroupCodes'] = bad
      assert_raises(contract::ContractError) { contract.parse!(broken) }
    end
  end

  # #1583: al materializar, los grupos de inserto de cada bahía quedan en la
  # definición del mueble (los lee el Inspector de la pieza del cajón).
  def test_insert_records_bay_accessory_groups_on_the_furniture_definition
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    layout_data['assemblies'][0]['accessoryGroupCodes'] = ['LATERAL_E']
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    result = @builder.insert_furniture(@model, { 'name' => 'Drawer Unit', 'furniture_definition_id' => 'f-def-1' },
                                       {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    groups = Granete::SketchUpExtension::Metadata::AssemblyAccessoryGroups.read(furniture.definition)
    assert_equal({ 'drawer-inst-1' => ['LATERAL_E'] }, groups)
  end

  # D1: Layout contract parses assemblies, validates basis, fails closed on invalid input
  def test_d1_layout_contract_parsing_and_validation
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)

    assert_equal 1, parsed.assemblies.length
    assembly = parsed.assemblies.first
    assert_equal 'drawer-inst-1', assembly.assembly_instance_id
    assert_equal 'agr-merivobox', assembly.agregado_id
    assert_equal 4, assembly.rigid_members.length
    assert_equal 1, assembly.fabricated_components.length

    # Fails closed on missing assemblyInstanceId
    bad_id = JSON.parse(JSON.generate(layout_data))
    bad_id['assemblies'].first.delete('assemblyInstanceId')
    assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(bad_id)
    end

    # Fails closed on missing agregadoId
    bad_agr = JSON.parse(JSON.generate(layout_data))
    bad_agr['assemblies'].first.delete('agregadoId')
    assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(bad_agr)
    end

    # Fails closed on mirrored basis (det = -1)
    mirrored = JSON.parse(JSON.generate(layout_data))
    mirrored['assemblies'].first['placement']['basis']['x'] = [-1.0, 0.0, 0.0]
    assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(mirrored)
    end

    # Fails closed when assembly has no members and no fabricated components
    empty_assembly = JSON.parse(JSON.generate(layout_data))
    empty_assembly['assemblies'].first['rigidMembers'] = []
    empty_assembly['assemblies'].first['fabricatedComponents'] = []
    assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(empty_assembly)
    end
  end

  # D2: Rigid members use exact visual pins; historical snapshots report historical_asset_missing
  def test_d2_exact_visual_pins_and_historical_snapshot
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    layout_data['assemblies'].first['isHistorical'] = true
    layout_data['assemblies'].first['snapshotId'] = 'snap-merivobox-v1'
    layout_data['assemblies'].first['rigidMembers'].first['assetRevisionId'] = 'rev-side-historical-unavail'

    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    first_member = parsed.assemblies.first.rigid_members.first
    assert first_member.historical?

    # Prefetch detects missing historical asset
    @builder.prefetch_visual_assets(@model, parsed)
    diag = @asset_loader.diagnostics.find { |d| d['placementId'] == first_member.placement_id }
    refute_nil diag
    assert_equal 'historical_asset_missing', diag['code']
  end

  # D3: MountFrame normalization occurs exactly once in AssetLoader
  def test_d3_mount_frame_normalization_applied_once
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    # Give sideLeft a MountFrame with non-zero origin and rotated basis
    layout_data['assemblies'].first['rigidMembers'].first['mountFrame'] = {
      'originMm' => [25.0, -10.0, 8.0],
      'basis' => {
        'x' => [0.0, 1.0, 0.0],
        'y' => [-1.0, 0.0, 0.0],
        'z' => [0.0, 0.0, 1.0]
      }
    }
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    side_left = furniture.definition.entities.instances.find { |inst| inst.name == 'Lateral Izquierdo' }
    refute_nil side_left

    # The mount origin in asset space [25, -10, 8] mm must map to expected furniture coordinates
    # T_placement = T_assembly * T_member, reflected (#1575)
    # assembly translation = [0, 100, 50], member translation = [10, 0, 10] => engine [10, 100, 60]
    # => mirrored x = 600 − 10 = 590 mm (mount normalization lands the mount
    # origin ON the placement point, so the assertion reads the placement).
    mount_origin_inches = Geom::Point3d.new(25.0 * MM, -10.0 * MM, 8.0 * MM)
    placed_point = mount_origin_inches.transform(side_left.transformation)

    assert_in_delta 590.0 * MM, placed_point.x, 1e-4
    assert_in_delta 100.0 * MM, placed_point.y, 1e-4
    assert_in_delta 60.0 * MM, placed_point.z, 1e-4

    # Negative test: applying normalization a second time would shift the point away from [590, 100, 60]
    norm = MountFrame.derive_normalization(
      MountFrameData.new(
        origin_mm: [25.0, -10.0, 8.0],
        basis: BasisData.new(x: [0.0, 1.0, 0.0], y: [-1.0, 0.0, 0.0], z: [0.0, 0.0, 1.0])
      )
    )
    t_double_normalized = side_left.transformation * norm.to_sketchup_transformation
    double_point = mount_origin_inches.transform(t_double_normalized)
    refute_in_delta 10.0 * MM, double_point.x, 0.1
  end

  # D4: Strict rigidity: det = +1.0 and scale is [1, 1, 1]
  def test_d4_rigid_members_never_scale
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    rigid_names = ['Lateral Izquierdo', 'Lateral Derecho', 'Guía Izquierda', 'Guía Derecha']
    rigid_instances = furniture.definition.entities.instances.select { |inst| rigid_names.include?(inst.name) }

    assert_equal 4, rigid_instances.length
    rigid_instances.each do |inst|
      t = inst.transformation
      det = compute_transform_determinant(t)
      assert_in_delta 1.0, det, 1e-4, "Instance #{inst.name} determinant must be +1.0 (got #{det})"

      x_scale = Math.sqrt((t.to_a[0]**2) + (t.to_a[1]**2) + (t.to_a[2]**2))
      y_scale = Math.sqrt((t.to_a[4]**2) + (t.to_a[5]**2) + (t.to_a[6]**2))
      z_scale = Math.sqrt((t.to_a[8]**2) + (t.to_a[9]**2) + (t.to_a[10]**2))

      assert_in_delta 1.0, x_scale, 1e-4, "Instance #{inst.name} X scale must be 1.0"
      assert_in_delta 1.0, y_scale, 1e-4, "Instance #{inst.name} Y scale must be 1.0"
      assert_in_delta 1.0, z_scale, 1e-4, "Instance #{inst.name} Z scale must be 1.0"
    end
  end

  # D5: Fixture 600 mm -> 800 mm: right translates +200 mm, left stays fixed, bottom regenerates
  def test_d5_fixture_600_to_800_translation_and_dimension_rebuild
    layout_initial = build_drawer_assembly_layout(width_mm: 600.0)
    parsed_initial = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_initial)
    definition = { 'name' => 'Drawer Unit', 'furniture_definition_id' => 'f-def-1' }

    # Step 1: Initial insertion at 600 mm
    result_initial = @builder.insert_furniture(@model, definition, { 'widthMm' => 600.0 },
                                               resolved_layout: parsed_initial)
    assert result_initial['success']
    furniture = @model.active_entities.instances.first

    side_l_initial = find_entity_by_name(furniture, 'Lateral Izquierdo')
    side_r_initial = find_entity_by_name(furniture, 'Lateral Derecho')
    runner_r_initial = find_entity_by_name(furniture, 'Guía Derecha')
    bottom_initial = find_entity_by_name(furniture, 'Fondo Cajón')

    orig_l_pos_x = side_l_initial.transformation.origin.x
    orig_r_pos_x = side_r_initial.transformation.origin.x
    orig_runner_r_pos_x = runner_r_initial.transformation.origin.x
    orig_bottom_def_name = bottom_initial.definition.name

    # Step 2: Rebuild at 800 mm
    layout_rebuilt = build_drawer_assembly_layout(width_mm: 800.0)
    parsed_rebuilt = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_rebuilt)
    result_rebuilt = @builder.update_furniture(@model, furniture, definition, { 'widthMm' => 800.0 },
                                               resolved_layout: parsed_rebuilt)
    assert result_rebuilt['success']

    side_l_rebuilt = find_entity_by_name(furniture, 'Lateral Izquierdo')
    side_r_rebuilt = find_entity_by_name(furniture, 'Lateral Derecho')
    runner_r_rebuilt = find_entity_by_name(furniture, 'Guía Derecha')
    bottom_rebuilt = find_entity_by_name(furniture, 'Fondo Cajón')

    # Left side: position unchanged
    # #1575: the mirrored world inverts the visual left/right roles — the
    # engine 'derecho' member (world x = W − 560) stays put on rebuild and
    # the engine 'izquierdo' (world x = W − 10) translates exactly +200 mm.
    assert_in_delta 0.0, side_r_rebuilt.transformation.origin.x - orig_r_pos_x, 1e-4
    delta_l_inches = side_l_rebuilt.transformation.origin.x - orig_l_pos_x
    assert_in_delta 200.0 * MM, delta_l_inches, 1e-4

    # Right runner: translated exactly +200 mm (mirrored: stays fixed)
    delta_runner_inches = runner_r_rebuilt.transformation.origin.x - orig_runner_r_pos_x
    assert_in_delta 0.0, delta_runner_inches, 1e-4

    # Bottom fabricated panel: new definition regenerated with width 765 mm
    refute_equal orig_bottom_def_name, bottom_rebuilt.definition.name
    # Bottom box extents should span 765 mm on X in local definition coordinates
    bottom_faces = bottom_rebuilt.definition.entities.faces
    refute_empty bottom_faces
  end

  # D6: Shared ComponentDefinition between members with same assetRevisionId
  def test_d6_shared_component_definition_for_same_asset_revision
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    side_l = find_entity_by_name(furniture, 'Lateral Izquierdo')
    side_r = find_entity_by_name(furniture, 'Lateral Derecho')

    assert_equal side_l.definition, side_r.definition, 'Left and right sides must share ComponentDefinition'
    refute_equal side_l.transformation.to_a, side_r.transformation.to_a, 'Transforms must be independent'
  end

  # D7: Stable identity and metadata
  def test_d7_stable_identity_and_metadata
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    side_r = find_entity_by_name(furniture, 'Lateral Derecho')
    bottom = find_entity_by_name(furniture, 'Fondo Cajón')

    side_r_meta = @store.read(side_r)
    assert_equal 'drawer-inst-1:sideRight', side_r_meta.dig('identity', 'instanceRef')
    assert_equal 'drawer-inst-1', side_r_meta.dig('identity', 'assemblyInstanceId')
    assert_equal 'agr-merivobox', side_r_meta.dig('identity', 'agregadoId')
    assert_equal 'sideRight', side_r_meta.dig('identity', 'memberId')

    bottom_meta = @store.read(bottom)
    assert_equal 'drawer-inst-1:bottom', bottom_meta.dig('identity', 'instanceRef')
    assert_equal 'drawer-inst-1', bottom_meta.dig('identity', 'assemblyInstanceId')
    assert_equal 'agr-merivobox', bottom_meta.dig('identity', 'agregadoId')
    assert_equal 'bottom', bottom_meta.dig('identity', 'componentId')
  end

  # D8: Assembly-level fail-before-mutate: 1 failing member aborts rebuild without touching old geometry
  def test_d8_assembly_level_fail_before_mutate
    initial_layout = build_drawer_assembly_layout(width_mm: 600.0)
    initial_parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(initial_layout)
    definition = { 'name' => 'Drawer Unit', 'furniture_definition_id' => 'f-def-1' }

    # Initial insertion succeeds
    initial_result = @builder.insert_furniture(@model, definition, {}, resolved_layout: initial_parsed)
    assert initial_result['success']
    furniture = @model.active_entities.instances.first
    initial_child_count = furniture.definition.entities.instances.length

    # Now make runnerRight fail during rebuild
    @downloader.fail_revision = 'rev-runner-1'

    rebuild_layout = build_drawer_assembly_layout(width_mm: 800.0)
    rebuild_parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(rebuild_layout)

    rebuild_result = @builder.update_furniture(@model, furniture, definition, { 'widthMm' => 800.0 },
                                               resolved_layout: rebuild_parsed)
    refute rebuild_result['success']
    assert_includes rebuild_result['error'], 'No se pudo descargar o cargar la geometría 3D'

    # The existing complete furniture was not cleared or mutated!
    assert_equal initial_child_count, furniture.definition.entities.instances.length
  end

  # D9: Exact thicknesses (15 mm bottom, 12 mm back)
  def test_d9_exact_non_18mm_thicknesses
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    # Add a back component with 12 mm thickness
    layout_data['assemblies'].first['fabricatedComponents'] << {
      'componentId' => 'back',
      'name' => 'Trasera Cajón',
      'slotId' => 'drawer_back',
      'widthMm' => 565.0,
      'thicknessMm' => 12.0,
      'lengthMm' => 140.0,
      'localTransform' => {
        'translationMm' => [17.5, 480.0, 10.0],
        'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
      }
    }
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    bottom = find_entity_by_name(furniture, 'Fondo Cajón')
    back = find_entity_by_name(furniture, 'Trasera Cajón')

    refute_nil bottom
    refute_nil back

    bottom_comp = parsed.assemblies.first.fabricated_components.find { |c| c.component_id == 'bottom' }
    back_comp = parsed.assemblies.first.fabricated_components.find { |c| c.component_id == 'back' }

    assert_equal 15.0, bottom_comp.thickness_mm
    assert_equal 12.0, back_comp.thickness_mm
  end

  # D10: Furniture world transform non-identity check: T_world = T_furniture * T_assembly * T_member * T_norm
  def test_d10_world_transformation_composition
    layout_data = build_drawer_assembly_layout(width_mm: 600.0)
    layout_data['assemblies'].first['placement'] = {
      'translationMm' => [50.0, 100.0, 30.0],
      'basis' => {
        'x' => [1.0, 0.0, 0.0],
        'y' => [0.0, 1.0, 0.0],
        'z' => [0.0, 0.0, 1.0]
      }
    }
    layout_data['assemblies'].first['rigidMembers'].first['localTransform'] = {
      'translationMm' => [10.0, 20.0, 5.0],
      'basis' => {
        'x' => [1.0, 0.0, 0.0],
        'y' => [0.0, 1.0, 0.0],
        'z' => [0.0, 0.0, 1.0]
      }
    }
    layout_data['assemblies'].first['rigidMembers'].first['mountFrame'] = {
      'originMm' => [5.0, -2.0, 3.0],
      'basis' => {
        'x' => [1.0, 0.0, 0.0],
        'y' => [0.0, 1.0, 0.0],
        'z' => [0.0, 0.0, 1.0]
      }
    }
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_data)
    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }

    # Place furniture in world with translation [1000, 500, 200] mm
    t_furniture = Geom::Transformation.translation(Geom::Vector3d.new(1000.0 * MM, 500.0 * MM, 200.0 * MM))
    result = @builder.place_existing_furniture(@model,
                                               furniture_instance_id: 'fi-world-1',
                                               definition: definition,
                                               parameters: {},
                                               resolved_layout: parsed,
                                               transformation: t_furniture)
    assert result['success']

    furniture = result['entity']
    side_left = find_entity_by_name(furniture, 'Lateral Izquierdo')
    refute_nil side_left

    # Analytical expectation for mount origin:
    # Furniture = [1000, 500, 200]
    # Assembly  = [50, 100, 30]
    # Member    = [10, 20, 5]
    # Engine composed x = 60; reflected (#1575) across the 600-wide plane:
    # X = 1000 + (600 − 60) = 1540 mm (mount normalization lands the mount
    # origin ON the placement point)
    # Y = 500 + 100 + 20 = 620 mm
    # Z = 200 + 30 + 5   = 235 mm
    mount_origin_inches = Geom::Point3d.new(5.0 * MM, -2.0 * MM, 3.0 * MM)
    t_world = furniture.transformation * side_left.transformation
    placed_world_point = mount_origin_inches.transform(t_world)

    assert_in_delta 1540.0 * MM, placed_world_point.x, 1e-4
    assert_in_delta 620.0 * MM, placed_world_point.y, 1e-4
    assert_in_delta 235.0 * MM, placed_world_point.z, 1e-4
  end

  # R1: Unify hardware placement contract:
  # LayoutAssemblyRigidMember is-a LayoutHardwarePlacement, and both go through
  # the exact same prefetch/download/load path.
  def test_r1_contract_unification_shared_prefetch_load_path
    normal_hw = Granete::SketchUpExtension::Library::LayoutHardwarePlacement.new(
      placement_id: 'hw-top-1',
      hardware_id: 'hw-pull-1',
      asset_id: 'ast-pull',
      asset_revision_id: 'rev-pull-1',
      preparation_state: 'prepared',
      mount_frame: MountFrameData.new(
        origin_mm: [0.0, 0.0, 0.0],
        basis: BasisData.new(x: [1.0, 0.0, 0.0], y: [0.0, 1.0, 0.0], z: [0.0, 0.0, 1.0])
      ),
      local_transform: {
        'translation' => [100.0, 200.0, 300.0],
        'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
      }
    )

    rigid_member = Granete::SketchUpExtension::Library::LayoutAssemblyRigidMember.new(
      member_id: 'sideRight',
      assembly_instance_id: 'asm-1',
      agregado_id: 'agr-1',
      hardware_id: 'hw-side-1',
      asset_id: 'ast-side',
      asset_revision_id: 'rev-side-1',
      preparation_state: 'prepared',
      mount_frame: MountFrameData.new(
        origin_mm: [0.0, 0.0, 0.0],
        basis: BasisData.new(x: [1.0, 0.0, 0.0], y: [0.0, 1.0, 0.0], z: [0.0, 0.0, 1.0])
      ),
      local_transform: {
        'translation' => [500.0, 0.0, 10.0],
        'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
      }
    )

    assert rigid_member.is_a?(Granete::SketchUpExtension::Library::LayoutHardwarePlacement)
    assert_equal 'asm-1:sideRight', rigid_member.placement_id
    assert_equal [500.0, 0.0, 10.0], rigid_member.translation
    assert_equal [500.0, 0.0, 10.0], rigid_member.local_translation
    refute rigid_member.historical?

    # Both pass filter_hardware_placements and prefetch identically
    pull_skp = File.join(@tmp_dir, 'pull.skp')
    File.binwrite(pull_skp, 'SKP PULL')
    downloader = FakeDownloader.new(
      nil,
      'rev-pull-1' => pull_skp,
      'rev-side-1' => @side_skp
    )
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(downloader: downloader, cache: @cache)
    loader.prefetch_hardware_assets([normal_hw, rigid_member], model: @model)

    assert loader.rebuild_preflight_ok?.first
    assert_equal :ready, loader.instance_variable_get(:@prefetch_results)['hw-top-1']
    assert_equal :ready, loader.instance_variable_get(:@prefetch_results)['asm-1:sideRight']
  end

  # R2: Historical identity fail-closed (RED/GREEN contract tests)
  def test_r2_historical_identity_fail_closed_contract
    layout = build_drawer_assembly_layout(width_mm: 600.0)
    layout['assemblies'].first['isHistorical'] = true

    # RED: isHistorical == true with recipeRevision nil
    layout['assemblies'].first.delete('recipeRevision')
    err1 = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    end
    assert_includes err1.message, 'requiere recipeRevision > 0'

    # RED: isHistorical == true with recipeRevision == 0
    layout['assemblies'].first['recipeRevision'] = 0
    err2 = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    end
    assert_includes err2.message, 'número positivo'

    # RED: isHistorical == true with missing/nil snapshotId
    layout['assemblies'].first['recipeRevision'] = 2
    layout['assemblies'].first.delete('snapshotId')
    err_nil = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    end
    assert_includes err_nil.message, 'requiere snapshotId no vacío'

    # RED: isHistorical == true with invalid snapshotId
    layout['assemblies'].first['snapshotId'] = ''
    err3 = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    end
    assert_includes err3.message, 'debe ser un string opaco no vacío'

    # GREEN: isHistorical == true with recipeRevision > 0 and snapshotId
    layout['assemblies'].first['snapshotId'] = 'snap-merivobox-v2'
    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    assembly = parsed.assemblies.first
    assert assembly.historical?
    assert_equal 2, assembly.recipe_revision
    assert_equal 'snap-merivobox-v2', assembly.snapshot_id
    assert assembly.rigid_members.all?(&:historical?)
    assert_equal 2, assembly.rigid_members.first.recipe_revision
    assert_equal 'snap-merivobox-v2', assembly.rigid_members.first.snapshot_id
  end

  # R3: Historical asset must never fall back to current/latest
  def test_r3_historical_asset_never_falls_back_to_current
    download_calls = []
    resolver_calls = []

    tracking_downloader = Class.new do
      attr_reader :download_calls

      def initialize(calls)
        @download_calls = calls
      end

      def download_asset(asset_id:, revision_id:, sha256: nil, expected_bytes: nil, org_id: nil)
        _ = [sha256, expected_bytes, org_id]
        @download_calls << { asset_id: asset_id, revision_id: revision_id }
        # AR2 fails (unavailable), only AR7 exists as current
        nil
      end
    end.new(download_calls)

    tracking_resolver = Class.new do
      attr_reader :resolver_calls

      def initialize(calls)
        @resolver_calls = calls
      end

      def resolve_skp_path(asset_id)
        @resolver_calls << asset_id
        '/fake/path/AR7.skp'
      end
    end.new(resolver_calls)

    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: tracking_downloader,
      resolver: tracking_resolver,
      cache: @cache
    )
    builder = Granete::SketchUpExtension::Model::FurnitureBuilder.new(
      metadata_store: @store,
      asset_loader: loader
    )

    layout = build_drawer_assembly_layout(width_mm: 600.0)
    layout['assemblies'].first['isHistorical'] = true
    layout['assemblies'].first['recipeRevision'] = 2
    layout['assemblies'].first['snapshotId'] = 'snap-ar2'
    layout['assemblies'].first['rigidMembers'].first['assetRevisionId'] = 'AR2'

    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    member = parsed.assemblies.first.rigid_members.first

    builder.prefetch_visual_assets(@model, parsed)

    assert_equal 4, download_calls.length
    assert(download_calls.any? { |c| c[:revision_id] == 'AR2' })
    assert_equal 0, resolver_calls.length, 'Must never query resolver or current catalog for historical asset'

    diag = loader.diagnostics.find { |d| d['placementId'] == member.placement_id }
    refute_nil diag
    assert_equal 'historical_asset_missing', diag['code']

    definition = { 'name' => 'Drawer Unit 600', 'furniture_definition_id' => 'f-def-1' }
    result = builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    side_left = find_entity_by_name(furniture, 'Lateral Izquierdo')
    refute_nil side_left

    meta = @store.read(side_left)
    refute_nil meta
    assert_equal 'AR2', meta.dig('intent', 'assetRevisionId')
    assert_equal 'proxy', meta.dig('intent', 'representation')
    refute_equal 'exact', meta.dig('intent', 'representation')
  end

  # R4: Geom::Transformation input equivalence regression
  def test_r4_geom_transformation_input_equivalence
    basis = {
      'x' => [0.0, 1.0, 0.0],
      'y' => [-1.0, 0.0, 0.0],
      'z' => [0.0, 0.0, 1.0]
    }
    translation_mm = [254.0, 508.0, 762.0]

    t_a = @asset_loader.send(:build_transform, translation_mm, basis)

    t_b = Geom::Transformation.axes(
      Geom::Point3d.new(10.0, 20.0, 30.0),
      Geom::Vector3d.new(0.0, 1.0, 0.0),
      Geom::Vector3d.new(-1.0, 0.0, 0.0),
      Geom::Vector3d.new(0.0, 0.0, 1.0)
    )
    t_b_out = @asset_loader.send(:build_transform, t_b, nil)

    assert_equal t_a.to_a, t_b_out.to_a, 'Both transform paths must produce identical 4x4 matrix'

    origin_a = Geom::Point3d.new(0, 0, 0).transform(t_a)
    origin_b = Geom::Point3d.new(0, 0, 0).transform(t_b_out)
    assert_in_delta origin_a.x, origin_b.x, 1e-6
    assert_in_delta origin_a.y, origin_b.y, 1e-6
    assert_in_delta origin_a.z, origin_b.z, 1e-6

    assert_in_delta 10.0, origin_b.x, 1e-6
    assert_in_delta 20.0, origin_b.y, 1e-6
    assert_in_delta 30.0, origin_b.z, 1e-6

    det_a = compute_transform_determinant(t_a)
    det_b = compute_transform_determinant(t_b_out)
    assert_in_delta 1.0, det_a, 1e-6
    assert_in_delta 1.0, det_b, 1e-6
  end

  # R5: Furniture-wide preflight: 1 failing member aborts before start_operation
  def test_r5_furniture_wide_preflight_fail_before_mutate
    layout_initial = build_drawer_assembly_layout(width_mm: 600.0)
    asm_b = JSON.parse(JSON.generate(layout_initial['assemblies'].first))
    asm_b['assemblyInstanceId'] = 'drawer-inst-2'
    asm_b['rigidMembers'].each { |m| m['localTransform']['translationMm'][2] += 200.0 }
    layout_initial['assemblies'] << asm_b

    parsed_initial = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_initial)
    definition = { 'name' => 'Double Drawer Unit', 'furniture_definition_id' => 'f-def-2' }

    result_init = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed_initial)
    assert result_init['success']
    furniture = @model.active_entities.instances.first
    initial_child_count = furniture.definition.entities.instances.length

    layout_rebuild = JSON.parse(JSON.generate(layout_initial))
    layout_rebuild['assemblies'][1]['rigidMembers'].first['assetRevisionId'] = 'rev-failing-member'
    @downloader.fail_revision = 'rev-failing-member'

    parsed_rebuild = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_rebuild)

    rebuild_result = @builder.update_furniture(@model, furniture, definition, { 'widthMm' => 600.0 },
                                               resolved_layout: parsed_rebuild)
    refute rebuild_result['success'], 'Rebuild must fail preflight'
    assert_includes rebuild_result['error'], 'No se pudo descargar o cargar'

    assert_equal initial_child_count, furniture.definition.entities.instances.length
  end

  # R10: Historical assembly requires exact non-empty snapshotId (RED/GREEN)
  def test_r10_historical_assembly_requires_exact_snapshot_id
    layout = build_drawer_assembly_layout(width_mm: 600.0)

    # RED: isHistorical == true with missing/nil snapshotId
    layout['assemblies'].first['isHistorical'] = true
    layout['assemblies'].first['recipeRevision'] = 2
    layout['assemblies'].first.delete('snapshotId')
    err_nil = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    end
    assert_includes err_nil.message, 'requiere snapshotId no vacío'

    # RED: isHistorical == true with empty snapshotId
    layout['assemblies'].first['snapshotId'] = ''
    err_empty = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    end
    assert_includes err_empty.message, 'debe ser un string opaco no vacío'

    # GREEN: Live/current does not require snapshotId
    layout['assemblies'].first['isHistorical'] = false
    layout['assemblies'].first['recipeRevision'] = 1
    layout['assemblies'].first.delete('snapshotId')
    live_parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    refute live_parsed.assemblies.first.historical?
    assert_nil live_parsed.assemblies.first.snapshot_id

    # GREEN: Historical with recipeRevision > 0 and snapshotId
    layout['assemblies'].first['isHistorical'] = true
    layout['assemblies'].first['recipeRevision'] = 2
    layout['assemblies'].first['snapshotId'] = 'snap-merivobox-v2'
    hist_parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    assert hist_parsed.assemblies.first.historical?
    assert_equal 'snap-merivobox-v2', hist_parsed.assemblies.first.snapshot_id
  end

  # R11: Parent assembly is the sole authority for historical identity; contradictions rejected
  def test_r11_parent_assembly_historical_authority_and_contradictions
    base_layout = build_drawer_assembly_layout(width_mm: 600.0)
    base_layout['assemblies'].first['isHistorical'] = true
    base_layout['assemblies'].first['recipeRevision'] = 2
    base_layout['assemblies'].first['snapshotId'] = 'snap-parent-1'

    # Contradiction: Assembly historical=true, Member historical=false
    layout_c1 = Marshal.load(Marshal.dump(base_layout))
    layout_c1['assemblies'].first['rigidMembers'].first['isHistorical'] = false
    err_c1 = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_c1)
    end
    assert_includes err_c1.message, 'contradice isHistorical del assembly padre'

    # Contradiction: Assembly snapshot=S1, Member snapshot=S2
    layout_c2 = Marshal.load(Marshal.dump(base_layout))
    layout_c2['assemblies'].first['rigidMembers'].first['snapshotId'] = 'snap-other-2'
    err_c2 = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_c2)
    end
    assert_includes err_c2.message, 'contradice snapshotId del assembly padre'

    # Contradiction: Assembly recipeRevision=2, Member recipeRevision=3
    layout_c3 = Marshal.load(Marshal.dump(base_layout))
    layout_c3['assemblies'].first['rigidMembers'].first['recipeRevision'] = 3
    err_c3 = assert_raises(Granete::SketchUpExtension::Library::LayoutResolutionError) do
      Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_c3)
    end
    assert_includes err_c3.message, 'contradice recipeRevision del assembly padre'

    # GREEN: Member omits fields -> inherits parent authority
    layout_ok = Marshal.load(Marshal.dump(base_layout))
    layout_ok['assemblies'].first['rigidMembers'].each do |m|
      m.delete('isHistorical')
      m.delete('recipeRevision')
      m.delete('snapshotId')
    end
    parsed_ok = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_ok)
    assembly = parsed_ok.assemblies.first
    assert assembly.rigid_members.all?(&:historical?)
    assert(assembly.rigid_members.all? { |m| m.recipe_revision == 2 })
    assert(assembly.rigid_members.all? { |m| m.snapshot_id == 'snap-parent-1' })

    # GREEN: Member includes matching fields -> accepted
    layout_matching = Marshal.load(Marshal.dump(base_layout))
    layout_matching['assemblies'].first['rigidMembers'].first['isHistorical'] = true
    layout_matching['assemblies'].first['rigidMembers'].first['recipeRevision'] = 2
    layout_matching['assemblies'].first['rigidMembers'].first['snapshotId'] = 'snap-parent-1'
    parsed_matching = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout_matching)
    assert parsed_matching.assemblies.first.rigid_members.first.historical?
  end

  # R12: Historical metadata preservation across rigid members
  def test_r12_historical_metadata_preservation
    layout = build_drawer_assembly_layout(width_mm: 600.0)
    layout['assemblies'].first['isHistorical'] = true
    layout['assemblies'].first['recipeRevision'] = 2
    layout['assemblies'].first['snapshotId'] = 'snap-merivobox-v2'

    parsed = Granete::SketchUpExtension::Library::LayoutContract.parse!(layout)
    definition = { 'name' => 'Historical Drawer Unit', 'furniture_definition_id' => 'f-def-hist' }

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: parsed)
    assert result['success']

    furniture = @model.active_entities.instances.first
    member_names = ['Lateral Izquierdo', 'Lateral Derecho', 'Guía Izquierda', 'Guía Derecha']
    member_instances = member_names.map { |name| find_entity_by_name(furniture, name) }
    assert member_instances.all?

    snapshot_ids = []
    member_instances.each do |ci|
      meta = @store.read(ci)
      assert_equal 'drawer-inst-1', meta.dig('identity', 'assemblyInstanceId')
      refute_nil meta.dig('identity', 'memberId')
      assert_equal 2, meta.dig('identity', 'recipeRevision')
      assert_equal 'snap-merivobox-v2', meta.dig('identity', 'snapshotId')
      refute_nil meta.dig('identity', 'assetRevisionId')
      refute_nil meta.dig('intent', 'assetRevisionId')
      assert_equal true, meta.dig('identity', 'isHistorical')
      snapshot_ids << meta.dig('identity', 'snapshotId')
    end

    # All members of the same assembly have the exact same snapshotId
    assert_equal ['snap-merivobox-v2'], snapshot_ids.uniq
  end

  private

  def find_entity_by_name(furniture, name)
    furniture.definition.entities.instances.find { |inst| inst.name == name }
  end

  def compute_transform_determinant(trans)
    a = trans.to_a
    # 3x3 rotation/scale submatrix determinant from SketchUp 4x4 matrix
    (a[0] * ((a[5] * a[10]) - (a[6] * a[9]))) -
      (a[1] * ((a[4] * a[10]) - (a[6] * a[8]))) +
      (a[2] * ((a[4] * a[9]) - (a[5] * a[8])))
  end

  def build_drawer_assembly_layout(width_mm: 600.0)
    delta = width_mm - 600.0
    {
      'furnitureDefinitionId' => '50000000-0000-0000-0000-0000000000d1',
      'definitionName' => "Mueble Cajonero #{width_mm.to_i}",
      'transformContract' => 'granete.local-basis.v1',
      'dimensionsMm' => [width_mm, 720.0, 560.0],
      'components' => [
        {
          'componentInstanceId' => 'cabinet-side-l',
          'name' => 'Lateral Carcasa',
          'slotId' => 'lateral_carcasa',
          'widthMm' => 18.0,
          'thicknessMm' => 560.0,
          'lengthMm' => 720.0,
          'localTransform' => {
            'translationMm' => [0.0, 0.0, 0.0],
            'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
          }
        }
      ],
      'assemblies' => [
        {
          'assemblyInstanceId' => 'drawer-inst-1',
          'agregadoId' => 'agr-merivobox',
          'recipeRevision' => 1,
          'isHistorical' => false,
          'dimensionsMm' => [width_mm, 150.0, 500.0],
          'placement' => {
            'translationMm' => [0.0, 100.0, 50.0],
            'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
          },
          'rigidMembers' => [
            {
              'memberId' => 'sideLeft',
              'role' => 'drawer_side_left',
              'name' => 'Lateral Izquierdo',
              'hardwareId' => 'hw-side-l',
              'assetId' => 'ast-side',
              'assetRevisionId' => 'rev-side-1',
              'preparationState' => 'prepared',
              'mountFrame' => {
                'originMm' => [0.0, 0.0, 0.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              },
              'localTransform' => {
                'translationMm' => [10.0, 0.0, 10.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              }
            },
            {
              'memberId' => 'sideRight',
              'role' => 'drawer_side_right',
              'name' => 'Lateral Derecho',
              'hardwareId' => 'hw-side-r',
              'assetId' => 'ast-side',
              'assetRevisionId' => 'rev-side-1',
              'preparationState' => 'prepared',
              'mountFrame' => {
                'originMm' => [0.0, 0.0, 0.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              },
              'localTransform' => {
                'translationMm' => [560.0 + delta, 0.0, 10.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              }
            },
            {
              'memberId' => 'runnerLeft',
              'role' => 'drawer_runner_left',
              'name' => 'Guía Izquierda',
              'hardwareId' => 'hw-runner-l',
              'assetId' => 'ast-runner',
              'assetRevisionId' => 'rev-runner-1',
              'preparationState' => 'prepared',
              'mountFrame' => {
                'originMm' => [0.0, 0.0, 0.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              },
              'localTransform' => {
                'translationMm' => [5.0, 0.0, 5.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              }
            },
            {
              'memberId' => 'runnerRight',
              'role' => 'drawer_runner_right',
              'name' => 'Guía Derecha',
              'hardwareId' => 'hw-runner-r',
              'assetId' => 'ast-runner',
              'assetRevisionId' => 'rev-runner-1',
              'preparationState' => 'prepared',
              'mountFrame' => {
                'originMm' => [0.0, 0.0, 0.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              },
              'localTransform' => {
                'translationMm' => [565.0 + delta, 0.0, 5.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              }
            }
          ],
          'fabricatedComponents' => [
            {
              'componentId' => 'bottom',
              'name' => 'Fondo Cajón',
              'slotId' => 'drawer_bottom',
              'widthMm' => 565.0 + delta,
              'thicknessMm' => 15.0,
              'lengthMm' => 480.0,
              'materialColorHex' => '#e0d8cc',
              'localTransform' => {
                'translationMm' => [17.5, 0.0, 10.0],
                'basis' => { 'x' => [1.0, 0.0, 0.0], 'y' => [0.0, 1.0, 0.0], 'z' => [0.0, 0.0, 1.0] }
              }
            }
          ]
        }
      ]
    }
  end
end
