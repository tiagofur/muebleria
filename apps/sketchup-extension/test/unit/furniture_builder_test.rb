# frozen_string_literal: true

require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/library/catalog_provider'
require_relative '../../src/granete_for_sketchup/library/layout_contract'
require_relative '../../src/granete_for_sketchup/model/furniture_builder'
require_relative '../../src/granete_for_sketchup/metadata/store'

class FurnitureBuilderTest < Minitest::Test
  MM = 1.0 / 25.4

  def setup
    SketchupStub.reset!
    @model = Sketchup.active_model
    @store = Granete::SketchUpExtension::Metadata::Store.new(@model)
    @builder = Granete::SketchUpExtension::Model::FurnitureBuilder.new(metadata_store: @store)
    @provider = Granete::SketchUpExtension::Library::CatalogProvider.new
  end

  def furniture_instance
    @model.active_entities.instances.first
  end

  def part_instances
    furniture_instance.definition.entities.instances
  end

  # The server-resolved layout in the #414 contract shape: local box extents
  # + authoritative local→furniture transform (right-handed basis). The AABB
  # fields are optional passthrough the renderer must not depend on.
  RESOLVED_LAYOUT_BODY = {
    'furnitureDefinitionId' => '11111111-1111-1111-1111-111111111111',
    'definitionName' => 'Base Una Puerta 600',
    'transformContract' => 'granete.local-basis.v1',
    'dimensionsMm' => [600, 720, 560],
    'components' => [
      { 'componentInstanceId' => 'st-side-l', 'componentDefinitionId' => 'st-side',
        'slotId' => 'lateral_izquierdo', 'role' => 'LATERAL',
        'name' => 'Lateral', 'kind' => 'board',
        'transform' => { 'translationMm' => [0, 0, 0] }, 'dimensionsMm' => [18, 560, 684],
        'localTransform' => {
          'translationMm' => [0, 560, 0],
          'basis' => { 'x' => [0, -1, 0], 'y' => [1, 0, 0], 'z' => [0, 0, 1] }
        },
        'lengthMm' => 684, 'widthMm' => 560, 'thicknessMm' => 18,
        'optionRole' => 'LATERAL', 'materialColorHex' => '#c8b89a' },
      { 'componentInstanceId' => 'st-side-r', 'componentDefinitionId' => 'st-side',
        'slotId' => 'lateral_derecho', 'role' => 'LATERAL',
        'name' => 'Lateral', 'kind' => 'board',
        'transform' => { 'translationMm' => [582, 0, 0] }, 'dimensionsMm' => [18, 560, 684],
        'localTransform' => {
          'translationMm' => [582, 560, 0],
          'basis' => { 'x' => [0, -1, 0], 'y' => [1, 0, 0], 'z' => [0, 0, 1] }
        },
        'lengthMm' => 684, 'widthMm' => 560, 'thicknessMm' => 18,
        'optionRole' => 'LATERAL', 'materialColorHex' => '#c8b89a' },
      { 'componentInstanceId' => 'mod-door', 'componentDefinitionId' => 'mod-door',
        'slotId' => 'puerta', 'role' => 'FRENTE',
        'name' => 'Puerta', 'kind' => 'board',
        'transform' => { 'translationMm' => [2, 560, 2] }, 'dimensionsMm' => [596, 18, 716],
        'localTransform' => {
          'translationMm' => [2, 560, 2],
          'basis' => { 'x' => [1, 0, 0], 'y' => [0, 1, 0], 'z' => [0, 0, 1] }
        },
        'lengthMm' => 716, 'widthMm' => 596, 'thicknessMm' => 18,
        'optionRole' => 'FRENTE', 'materialId' => 'mat-oak', 'materialCode' => 'ROBLE-CLARO',
        'materialName' => 'Roble Claro', 'materialColorHex' => '#c4a574' }
    ],
    'hardware' => [
      { 'placementId' => 'mod-door-hw-0', 'hardwareId' => 'hw-handle', 'name' => 'Manija 160',
        'shape' => 'bar-pull', 'hostComponentInstanceId' => 'mod-door', 'anchorFace' => 'front',
        'placementKind' => 'manual',
        'transform' => { 'translationMm' => [542, 578, 282] }, 'dimensionsMm' => [32, 25, 160],
        'colorHex' => '#c0c0c0' }
    ]
  }.freeze

  def native_layout(body = RESOLVED_LAYOUT_BODY)
    Granete::SketchUpExtension::Library::LayoutContract.parse!(JSON.parse(JSON.generate(body)))
  end

  def test_inserts_native_furniture_hierarchy_with_components_and_metadata
    definition = @provider.find_definition('kitchen-base-standard')
    result = @builder.insert_furniture(@model, definition,
                                       { 'widthMm' => 600, 'shelfCount' => 2, 'doorCount' => 1 })

    assert result['success']
    assert_equal 'Gabinete Base Estándar', result['name']
    assert_equal 5, result['component_count']

    # Top level: one native ComponentInstance, no Group wrapper anywhere.
    furniture = furniture_instance
    assert_instance_of SketchupStub::ComponentInstanceStub, furniture
    assert_empty @model.active_entities.groups
    assert_includes furniture.name, 'Gabinete Base Estándar'
    assert furniture.definition.name.start_with?('Granete · Mueble · ')

    # Furniture metadata
    furniture_meta = @store.read(furniture)
    assert_equal 'furnitureInstance', furniture_meta['kind']
    assert_equal 'kitchen-base-standard', furniture_meta['intent']['furnitureDefinitionId']
    assert_equal 600, furniture_meta['intent']['parameters']['widthMm']

    # Children: native ComponentInstances with local geometry at origin.
    assert_equal 5, part_instances.length
    part_instances.each do |part|
      assert_instance_of SketchupStub::ComponentInstanceStub, part
      assert_empty part.definition.entities.groups
      refute_empty part.definition.entities.faces
    end

    first_part = part_instances.first
    comp_meta = @store.read(first_part)
    assert_equal 'componentInstance', comp_meta['kind']
    assert_equal 'left_side', comp_meta['intent']['semanticRole']
    assert_equal comp_meta.dig('identity', 'instanceRef'),
                 comp_meta.dig('identity', 'componentInstanceId')

    # One flat undoable gesture per interaction: exactly one start/commit pair,
    # no nested operations from metadata writes.
    assert_equal [[:start, 'Insertar Mueble Gabinete Base Estándar', true], :commit],
                 @model.operations
  end

  def test_insertion_selects_the_new_furniture_and_activates_move_tool
    definition = @provider.find_definition('kitchen-base-standard')
    @builder.insert_furniture(@model, definition,
                              { 'widthMm' => 600, 'shelfCount' => 2, 'doorCount' => 1 })

    # Placement assist: the fresh furniture stays selected and the Move tool is
    # activated so the user lands it where intended (interim north-star step).
    assert_equal [furniture_instance], @model.selection.items
    assert_includes SketchupStub.send_actions, 'selectMoveTool:'
    # Selection is UI state, not an undoable model operation.
    assert_equal [[:start, 'Insertar Mueble Gabinete Base Estándar', true], :commit],
                 @model.operations
  end

  # #469 increment 4 — the placement-tool commit: the root is created at
  # the ACCEPTED transform inside the ONE undoable operation, no Move
  # handoff, no selection hijack, and the generic composition persists its
  # placement envelope (the same shared authority the local preview used).
  def test_insertion_with_transformation_places_at_final_pose_without_move_handoff
    definition = @provider.find_definition('kitchen-base-standard')
    accepted = Geom::Transformation.axes(Geom::Point3d.new(120 * MM, 40 * MM, 10 * MM),
                                         Geom::Vector3d.new(0, 1, 0),
                                         Geom::Vector3d.new(-1, 0, 0),
                                         Geom::Vector3d.new(0, 0, 1))

    result = @builder.insert_furniture(@model, definition, { 'widthMm' => 600 },
                                       transformation: accepted, prepare: false)

    assert result['success']
    furniture = furniture_instance
    assert_equal accepted, furniture.transformation, 'the click IS the placement — no create-then-move'
    assert_in_delta 120 * MM, furniture.transformation.origin.x, 1e-9
    assert_empty SketchupStub.send_actions, 'no selectMoveTool handoff'
    assert_empty @model.selection.items
    # Creation AND transform land in ONE operation (one undo removes it all).
    assert_equal [[:start, 'Insertar Mueble Gabinete Base Estándar', true], :commit],
                 @model.operations

    envelope = @store.read(furniture)['placementEnvelopeMm']
    assert_equal [0.0, 0.0, 0.0], envelope['min_mm']
    assert_equal [600.0, 590.0, 720.0], envelope['max_mm'],
                 'layout-less inserts persist the generic box the preview showed'
  end

  def test_preserves_false_and_omits_missing_optional_parameters_in_authoritative_intent
    definition = JSON.parse(JSON.generate(@provider.find_definition('kitchen-base-standard')))
    definition['parameters'] << {
      'name' => 'softClose', 'label' => 'Cierre suave', 'type' => 'boolean',
      'defaultValue' => true, 'category' => 'metadata'
    }
    definition['parameters'] << {
      'name' => 'note', 'label' => 'Nota', 'type' => 'string', 'category' => 'metadata'
    }

    result = @builder.insert_furniture(@model, definition, { 'softClose' => false },
                                       resolved_layout: native_layout)

    assert result['success']
    assert_equal false, result['parameters']['softClose']
    refute_includes result['parameters'], 'note'
    metadata = @store.read(furniture_instance)
    assert_equal false, metadata.dig('intent', 'parameters', 'softClose')
    refute_includes metadata.dig('intent', 'parameters'), 'note'
  end

  def test_updates_furniture_in_place_regenerating_components_and_preserving_identity
    definition = @provider.find_definition('kitchen-base-standard')
    insert_result = @builder.insert_furniture(@model, definition,
                                              { 'widthMm' => 600, 'shelfCount' => 1, 'doorCount' => 1 })
    furniture = furniture_instance
    initial_id = insert_result['instance_id']
    # User moved/rotated the furniture after insertion: the rebuild must keep
    # the world transform untouched.
    moved = Geom::Transformation.axes(Geom::Point3d.new(120 * MM, 40 * MM, 0),
                                      Geom::Vector3d.new(0, 1, 0),
                                      Geom::Vector3d.new(-1, 0, 0),
                                      Geom::Vector3d.new(0, 0, 1))
    furniture.transformation = moved

    update_result = @builder.update_furniture(@model, furniture, definition,
                                              { 'widthMm' => 900, 'shelfCount' => 3, 'doorCount' => 1 })

    assert update_result['success']
    assert_equal initial_id, update_result['instance_id']
    # 2 laterals + 3 shelves + 1 door = 6 components
    assert_equal 6, update_result['component_count']
    assert_equal 6, part_instances.length
    # Same host instance object, same world transform.
    assert_same furniture, furniture_instance
    assert_equal moved, furniture_instance.transformation

    updated_meta = @store.read(furniture)
    assert_equal 900, updated_meta['intent']['parameters']['widthMm']
    assert_equal 3, updated_meta['intent']['parameters']['shelfCount']
  end

  def test_inserts_the_full_resolved_composition_with_hardware
    definition = @provider.find_definition('kitchen-base-standard')

    result = @builder.insert_furniture(@model, definition,
                                       { 'widthMm' => 600, 'heightMm' => 720, 'depthMm' => 560 },
                                       resolved_layout: native_layout)

    assert result['success']
    # Every resolved element materializes: 3 boards + 1 handle. This is the
    # regression behind "solo se generan los laterales / 2 piezas".
    assert_equal 4, result['component_count']
    assert_equal 3, result['board_count']
    assert_equal 1, result['hardware_count']

    assert_equal 4, part_instances.length
    names = part_instances.map(&:name)
    assert_includes names, 'Lateral'
    assert_includes names, 'Puerta'
    assert_includes names, 'Manija 160'

    # The handle keeps its host identity in the component metadata.
    handle = part_instances.find { |p| p.name == 'Manija 160' }
    handle_meta = @store.read(handle)
    assert_equal 'componentInstance', handle_meta['kind']
    assert_equal 'hardware_mod-door-hw-0', handle_meta['intent']['semanticRole']
    assert_equal 'mod-door', handle_meta['intent']['hostComponentInstanceId']
    # #476 explicit semantic discriminators: entity class, hardware
    # definition and the contract's placement provenance are stored data —
    # never name-derived. Hardware owns its occurrence namespace.
    assert_equal 'hardware', handle_meta['intent']['entityClass']
    assert_equal 'hw-handle', handle_meta['intent']['hardwareDefinitionId']
    assert_equal 'manual', handle_meta['intent']['placementKind']
    assert_equal 'mod-door-hw-0', handle_meta.dig('identity', 'hardwarePlacementId')
    assert_nil handle_meta['identity']['componentInstanceId']

    door = part_instances.find { |p| p.name == 'Puerta' }
    door_meta = @store.read(door)
    assert_equal 'part', door_meta['intent']['entityClass']
    assert_equal 'mod-door', door_meta.dig('identity', 'componentInstanceId')

    assert_equal [[:start, 'Insertar Mueble Gabinete Base Estándar', true], :commit],
                 @model.operations
  end

  def test_resolved_components_are_painted_with_material_colors
    definition = @provider.find_definition('kitchen-base-standard')
    @builder.insert_furniture(@model, definition, {}, resolved_layout: native_layout)

    # The chosen board becomes a namespaced SketchUp material with its color,
    # and the component instance is painted with it.
    door = part_instances.find { |p| p.name == 'Puerta' }
    refute_nil door.material
    assert_equal 'Granete · Roble Claro', door.material.name
    assert_equal '#c4a574', door.material.color

    # Roles without an explicit choice keep the palette fallback color.
    lateral = part_instances.find { |p| p.name == 'Lateral' }
    assert_equal 'Granete · LATERAL', lateral.material.name
    assert_equal '#c8b89a', lateral.material.color

    # Hardware paints with its own preview color.
    handle = part_instances.find { |p| p.name == 'Manija 160' }
    assert_equal '#c0c0c0', handle.material.color

    # Same role reuses one material (no duplicates per copy).
    assert_equal 3, @model.materials.materials.length
  end

  def test_updates_furniture_with_a_new_resolved_composition
    definition = @provider.find_definition('kitchen-base-standard')
    @builder.insert_furniture(@model, definition, {}, resolved_layout: native_layout)

    shrunk = JSON.parse(JSON.generate(RESOLVED_LAYOUT_BODY))
    shrunk['components'] = shrunk['components'].first(2)
    shrunk['hardware'] = []

    result = @builder.update_furniture(@model, furniture_instance, definition, {},
                                       resolved_layout: native_layout(shrunk))

    assert result['success']
    assert_equal 2, result['component_count']
    assert_equal 2, part_instances.length
    # Definitions orphaned by the rebuild are cleaned up, scoped to Granete
    # part/hardware definitions with zero live instances.
    orphan = @model.definitions.find { |d| d.name.include?('mod-door') }
    assert_nil orphan
  end

  def test_inserts_resolved_composition_with_long_composite_hardware_id
    definition = @provider.find_definition('kitchen-base-standard')
    long_hw_layout = JSON.parse(JSON.generate(RESOLVED_LAYOUT_BODY))
    long_hw_layout['hardware'] = [
      {
        'placementId' => 'agr-agr-1786465647616-8jgc-u0-a0000008-0000-0000-0000-000000000001-copy-0-hw-0',
        'hardwareId' => 'a0000003-0000-0000-0000-000000000002',
        'name' => 'Jaladera Acero Inox',
        'shape' => 'bar-pull',
        'hostComponentInstanceId' => 'agr-agr-1786465647616-8jgc-u0-a0000008-0000-0000-0000-000000000001-copy-0',
        'anchorFace' => 'front',
        'transform' => { 'translationMm' => [552, 578, 592] },
        'dimensionsMm' => [32, 25, 96],
        'colorHex' => '#1a1a1a'
      }
    ]

    result = @builder.insert_furniture(@model, definition, {}, resolved_layout: native_layout(long_hw_layout))

    assert result['success'], "insert failed with: #{result['error']}"
    assert_equal 4, result['component_count']
    assert_equal 1, result['hardware_count']

    hw_instance = part_instances.find { |p| p.name == 'Jaladera Acero Inox' }
    refute_nil hw_instance
    assert_instance_of SketchupStub::ComponentInstanceStub, hw_instance
    hw_meta = @store.read(hw_instance)
    assert_equal 'componentInstance', hw_meta['kind']
    assert_equal 'hardware_agr-agr-1786465647616-8jgc-u0-a0000008-0000-0000-0000-000000000001-copy-0-hw-0',
                 hw_meta['intent']['semanticRole']
  end

  def test_ensures_downward_normal_faces_are_reversed_upwards
    # In SketchUp, ground plane faces often default to downward normal (-Z).
    # Builder must reverse them so pushpull extrudes upwards (+Z).
    definition = @model.definitions.add('test-board')

    Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(definition, 600, 500, 720)

    face = definition.entities.faces.first
    refute_nil face
    assert face.normal.z.positive?, 'Face normal must be reversed to point upwards (+Z)'
  end

  def test_resolved_components_apply_physical_scale_texture
    definition = @provider.find_definition('kitchen-base-standard')
    fake_texture_file = File.expand_path('../support/fixtures/oak_test.jpg', __dir__)
    FileUtils.mkdir_p(File.dirname(fake_texture_file))
    File.write(fake_texture_file, 'fake-image-data')

    cache_mock = Object.new
    cache_mock.define_singleton_method(:resolve_texture) { |_url| fake_texture_file }

    builder = Granete::SketchUpExtension::Model::FurnitureBuilder.new(
      metadata_store: @store,
      texture_cache: cache_mock
    )

    textured_layout = JSON.parse(JSON.generate(RESOLVED_LAYOUT_BODY))
    textured_layout['components'].last['materialTextureUrl'] = '/api/media/oak_test.jpg'
    textured_layout['components'].last['materialTextureTileWidthMm'] = 1830.0
    textured_layout['components'].last['materialTextureTileLengthMm'] = 2440.0

    builder.insert_furniture(@model, definition, {}, resolved_layout: native_layout(textured_layout))

    door = part_instances.find { |p| p.name == 'Puerta' }
    refute_nil door.material
    refute_nil door.material.texture
    assert_equal fake_texture_file, door.material.texture.filename
    assert_in_delta 72.047, door.material.texture.size[0], 0.01
    assert_in_delta 96.063, door.material.texture.size[1], 0.01
  ensure
    FileUtils.rm_f(fake_texture_file)
  end

  def test_boards_sharing_a_material_load_its_texture_once
    Dir.mktmpdir do |dir|
      oak = File.join(dir, 'oak.jpg')
      pine = File.join(dir, 'pine.jpg')
      [oak, pine].each { |path| File.write(path, 'fake-image-data') }
      applier = Granete::SketchUpExtension::Model::MaterialApplier
      paint = lambda do |path, tile|
        board = Struct.new(:material).new
        applier.apply(@model, board, 'Roble', '#c08040', texture_path: path, tile_width_mm: tile, tile_length_mm: 1200)
        board.material
      end

      materials = Array.new(3) { paint.call(oak, 600) }
      assert_equal 1, materials.uniq.length
      assert_equal 1, materials.first.texture_loads
      assert_equal oak, materials.first.texture.filename

      # A changed photo or tile size does repaint.
      assert_equal pine, paint.call(pine, 600).texture.filename
      assert_in_delta 800 / 25.4, paint.call(pine, 800).texture.size[0], 0.001
    end
  end

  # --- #558 relationship persistence tri-state --------------------------------
  #
  # nil preserves the stored relationship state verbatim (caller supplied no
  # relationship state), [] clears authoritatively, and a non-empty Array
  # replaces with the authoritative resolve output.

  SHELF_RELATIONSHIPS = [
    {
      'relationshipId' => 'rel-shelf-01',
      'kind' => 'shelf-support',
      'source' => { 'componentInstanceId' => 'shelf-01', 'role' => 'shelf-edge' },
      'targets' => [
        { 'componentInstanceId' => 'side-left-01', 'role' => 'inside-face' },
        { 'componentInstanceId' => 'side-right-01', 'role' => 'inside-face' }
      ]
    }
  ].freeze

  REPLACEMENT_RELATIONSHIPS = [
    {
      'relationshipId' => 'rel-new-02',
      'kind' => 'shelf-support',
      'source' => { 'componentInstanceId' => 'shelf-02', 'role' => 'shelf-edge' },
      'targets' => [{ 'componentInstanceId' => 'side-left-01', 'role' => 'inside-face' }]
    }
  ].freeze

  def catalog_definition
    @provider.find_definition('kitchen-base-standard')
  end

  def furniture_with_stored_relationships
    @builder.insert_furniture(@model, catalog_definition,
                              { 'widthMm' => 600, 'shelfCount' => 1, 'doorCount' => 1 })
    result = @builder.update_furniture(@model, furniture_instance, catalog_definition, {},
                                       relationships: SHELF_RELATIONSHIPS)
    assert result['success']
    assert_equal SHELF_RELATIONSHIPS, @store.read(furniture_instance)['relationships']
    furniture_instance
  end

  def test_update_with_nil_relationships_preserves_stored_ones
    furniture_with_stored_relationships

    result = @builder.update_furniture(@model, furniture_instance, catalog_definition,
                                       { 'shelfCount' => 2 }, relationships: nil)

    assert result['success']
    assert_equal SHELF_RELATIONSHIPS, @store.read(furniture_instance)['relationships'],
                 'relationships: nil means "caller supplied no relationship state" and must preserve'
  end

  def test_update_with_empty_relationships_clears_stored_ones
    furniture_with_stored_relationships

    result = @builder.update_furniture(@model, furniture_instance, catalog_definition,
                                       {}, relationships: [])

    assert result['success']
    metadata = @store.read(furniture_instance)
    refute metadata.key?('relationships'), 'relationships: [] is the authoritative empty set and must clear'
  end

  def test_update_with_new_relationships_replaces_stored_ones
    furniture_with_stored_relationships

    result = @builder.update_furniture(@model, furniture_instance, catalog_definition,
                                       {}, relationships: REPLACEMENT_RELATIONSHIPS)

    assert result['success']
    metadata = @store.read(furniture_instance)
    assert_equal REPLACEMENT_RELATIONSHIPS, metadata['relationships']
    relationship_ids = metadata['relationships'].map { |rel| rel['relationshipId'] }
    refute_includes relationship_ids, 'rel-shelf-01'
  end

  def test_place_existing_furniture_persists_supplied_relationships
    result = @builder.place_existing_furniture(
      @model,
      furniture_instance_id: '51000000-0000-0000-0000-0000000004f0',
      definition: catalog_definition,
      parameters: {},
      resolved_layout: native_layout,
      relationships: SHELF_RELATIONSHIPS
    )

    assert result['success']
    assert_equal SHELF_RELATIONSHIPS, @store.read(furniture_instance)['relationships']
    assert_equal [[:start, 'Colocar Mueble del Proyecto Gabinete Base Estándar', true], :commit],
                 @model.operations
  end

  def test_relationship_state_of_unexpected_type_fails_closed
    furniture_with_stored_relationships

    error = assert_raises ArgumentError do
      Granete::SketchUpExtension::Model::MetadataWriter.write_furniture(
        @store, furniture_instance, 'inst-x', catalog_definition, {},
        relationships: 'rel-shelf-01'
      )
    end
    assert_match(/relationships/, error.message)
    # Fail-closed: the invalid call changed nothing.
    assert_equal SHELF_RELATIONSHIPS, @store.read(furniture_instance)['relationships']
  end

  def test_resolved_hardware_uses_asset_loader_when_asset_available
    definition = @provider.find_definition('kitchen-base-standard')
    loaded = []
    loader_mock = Object.new
    loader_mock.define_singleton_method(:load_asset_instance) do |_model, asset_id, target, pos, **_kwargs|
      loaded << { asset_id: asset_id, target: target, pos: pos }
      hardware_def = SketchupStub.active_model.definitions.add('loaded-asset')
      target.entities.add_instance(hardware_def, Geom::Transformation.identity)
    end

    builder = Granete::SketchUpExtension::Model::FurnitureBuilder.new(
      metadata_store: @store,
      asset_loader: loader_mock
    )

    layout_with_hardware = JSON.parse(JSON.generate(RESOLVED_LAYOUT_BODY))
    layout_with_hardware['hardware'] = [
      {
        'placementId' => 'hw-profile-0',
        'assetId' => 'handle_profile_96',
        'name' => 'Tirador Perfil',
        'hostComponentInstanceId' => 'mod-door',
        'transform' => { 'translationMm' => [100, 20, 700] },
        'dimensionsMm' => [96, 32, 25]
      }
    ]

    builder.insert_furniture(@model, definition, {}, resolved_layout: native_layout(layout_with_hardware))

    assert_equal 1, loaded.length
    assert_equal 'handle_profile_96', loaded.first[:asset_id]
    # #1575: the placement point mirrors across the 600-wide plane.
    assert_equal [500, 20, 700], loaded.first[:pos]
    # The asset lands INSIDE the furniture's isolated definition, as a native
    # instance carrying Granete metadata.
    assert_equal furniture_instance.definition, loaded.first[:target]
    asset_instance = part_instances.find { |p| p.name == 'Tirador Perfil' }
    refute_nil asset_instance
    meta = @store.read(asset_instance)
    assert_equal 'componentInstance', meta['kind']
    assert_equal 'hardware_hw-profile-0', meta['intent']['semanticRole']
  end

  # #1287 / §13.3: a notched board builds as stacked segments (full sections
  # plus the front-reduced band) — the visible subtraction without booleans.
  def test_build_local_box_with_corner_notch_builds_stacked_segments
    definition = @model.definitions.add('test-notched-board')
    notch = {
      'startMm' => [541.0, 0.0, 100.0], 'sizeMm' => [19.0, 18.0, 10.0],
      'profileId' => 'profile.gola-l.8006', 'boundary' => 'top'
    }

    Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
      definition, 560, 18, 684, notches: [notch]
    )

    assert_equal 3, definition.entities.faces.size, 'full + reduced + full segments'
  end

  # The real catalog's lateral convention: local X = thickness (18), local
  # Y = depth (590) — the mirror of the fixture above. The through axis is
  # whichever span the notch covers fully; the reduction lands on Y.
  def test_build_local_box_through_on_x_builds_stacked_segments
    definition = @model.definitions.add('test-notched-board-x-through')
    notch = {
      'startMm' => [0.0, 571.0, 100.0], 'sizeMm' => [18.0, 19.0, 10.0],
      'profileId' => 'profile.gola-l.8006', 'boundary' => 'top'
    }

    Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
      definition, 18, 590, 684, notches: [notch]
    )

    assert_equal 3, definition.entities.faces.size, 'full + reduced + full segments'
  end

  def test_build_local_box_notch_must_run_through_thickness
    definition = @model.definitions.add('test-bad-notch')
    notch = { 'startMm' => [541.0, 0.0, 100.0], 'sizeMm' => [19.0, 10.0, 10.0] }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 560, 18, 684, notches: [notch]
      )
    end
  end

  def test_build_local_box_interior_notch_fails_loud
    definition = @model.definitions.add('test-interior-notch')
    notch = { 'startMm' => [100.0, 0.0, 100.0], 'sizeMm' => [19.0, 18.0, 10.0] }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 560, 18, 684, notches: [notch]
      )
    end
  end

  # #1327 — el render del bisel, host-fiel al estudio de SketchUp:
  # add_face toma la normal del winding y pushpull extruye hacia esa
  # normal, así que el prisma se construye POR VÉRTICES con anillos
  # orientados hacia afuera (Newell vs centroide), y la esquina del corte
  # + el eje de extrusión salen de la BASIS publicada del tablero — nunca
  # inferidos de la banda. Fixture: el caso real del owner (puerta
  # 596×15×681, bisel 13/13, basis identidad).
  IDENTITY_BASIS = { 'x' => [1, 0, 0], 'y' => [0, 1, 0], 'z' => [0, 0, 1] }.freeze
  MIRRORED_BASIS = { 'x' => [1, 0, 0], 'y' => [0, -1, 0], 'z' => [0, 0, 1] }.freeze

  def test_build_local_box_with_top_bevel_builds_basis_aware_wedge
    definition = @model.definitions.add('test-beveled-door')
    # #1342: la banda abraza el ATRÁS (y 0..13): el bisel rebaja el borde
    # hacia atrás y el frente queda lleno con el plano 15−13=2 arriba.
    bevel = {
      'startMm' => [0.0, 0.0, 668.0], 'sizeMm' => [596.0, 13.0, 13.0],
      'angleDeg' => 45.0, 'edge' => 'top_front',
      'profileId' => 'profile.gola-italiano.tira', 'boundary' => 'top'
    }

    Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
      definition, 596, 15, 681, bevels: [bevel], basis: IDENTITY_BASIS
    )

    # #1342: la puerta es UN prisma de perfil chaflanado — 2 secciones
    # pentagonales + 5 lados = 7 caras, sin costuras horizontales.
    assert_equal 7, definition.entities.faces.size, 'perfil prism (2 secciones + 5 lados)'
    # La sección (pentágono en x=0): frente local = final de Y ⇒ esquina
    # cortada (y=0, z=681) = ATRÁS-arriba; el frente (y=15) llega lleno
    # hasta 681, el plano superior queda y 13..15 y el atrás baja a 668.
    section = definition.entities.faces
                        .select { |f| f.points.size == 5 }
                        .find { |f| f.points.all? { |p| (p.x - 0.0).abs < 1.0e-6 } }
    refute_nil section, 'la sección pentagonal del perfil debe existir en x=0'
    pts = section.points.map { |p| [p.x, p.y, p.z] }
    assert_in_delta 0.0 * MM, pts.map { |p| p[1] }.min, 1.0e-6
    assert_in_delta 15.0 * MM, pts.map { |p| p[1] }.max, 1.0e-6
    assert_in_delta 0.0 * MM, pts.map { |p| p[2] }.min, 1.0e-6
    assert_in_delta 681.0 * MM, pts.map { |p| p[2] }.max, 1.0e-6
    # La esquina CORTADA (y=0, z=681) NO existe; el frente-arriba (y=15, z=681) SÍ.
    cut_present = pts.any? { |p| (p[1] - 0.0).abs < 1.0e-6 && (p[2] - (681.0 * MM)).abs < 1.0e-6 }
    refute cut_present, 'la esquina trasera-superior debe estar cortada a 45°'
    front_top = pts.any? { |p| (p[1] - (15.0 * MM)).abs < 1.0e-6 && (p[2] - (681.0 * MM)).abs < 1.0e-6 }
    assert front_top, 'la cara frontal llega LLENA hasta arriba (rebaja hacia atrás)'
    flat_top = pts.any? { |p| (p[1] - (13.0 * MM)).abs < 1.0e-6 && (p[2] - (681.0 * MM)).abs < 1.0e-6 }
    assert flat_top, 'el plano superior conserva espesor−pata (13) al frente'
    back_low = pts.any? { |p| (p[1] - 0.0).abs < 1.0e-6 && (p[2] - (668.0 * MM)).abs < 1.0e-6 }
    assert back_low, 'la cara trasera baja 13 (rebaja por detrás)'
  end

  # #1342 — regression: the wedge's EVERY face must be wound OUTWARD (the
  # normal points away from the wedge's centroid). The previous ring_normal
  # (consecutive-delta products, not Newell) returned garbage normals, the
  # dot test fired on noise, and the wedge shipped ALL-INWARD — the real
  # host rendered the inverted white prism the owner photographed.
  def test_build_local_box_bevel_wedge_faces_are_wound_outward
    definition = @model.definitions.add('test-beveled-door-outward')
    bevel = {
      'startMm' => [0.0, 0.0, 668.0], 'sizeMm' => [396.0, 13.0, 13.0],
      'angleDeg' => 45.0, 'edge' => 'top_front',
      'profileId' => 'profile.gola-italiano.tira', 'boundary' => 'top'
    }
    Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
      definition, 396, 15, 681, bevels: [bevel], basis: IDENTITY_BASIS
    )

    # Las 7 caras del PRISMA de perfil completo (la puerta entera).
    wedge_faces = definition.entities.faces
    assert_equal 7, wedge_faces.size
    points = wedge_faces.flat_map { |face| face.points.map { |pt| [pt.x, pt.y, pt.z] } }
    centroid = points.transpose.map { |axis| axis.sum / points.size.to_f }
    wedge_faces.each_with_index do |face, index|
      ring = face.points.map { |p| [p.x, p.y, p.z] }
      center = ring.transpose.map { |axis| axis.sum / ring.size.to_f }
      outward = center.zip(centroid).map { |f, c| f - c }
      normal = [face.normal.x, face.normal.y, face.normal.z]
      dot = normal.zip(outward).sum { |n, o| (n * o).to_f }
      assert dot.positive?,
             "la cara #{index} del bisel quedó INWARD (dot=#{dot.round(3)}): prisma invertido"
    end

    # The RAMP face specifically: its normal must point UP-BACK (−y +z) —
    # the visible 45° shoulder of the rebaje toward the back (#1342).
    ramp = wedge_faces.find do |face|
      ring = face.points.map { |p| [p.x / MM, p.y / MM, p.z / MM] }
      next false unless ring.size == 4

      ys = ring.map { |p| p[1] }.sort
      zs = ring.map { |p| p[2] }.sort
      (ys.first - 0.0).abs < 0.01 && (ys.last - 13.0).abs < 0.01 &&
        (zs.first - 668.0).abs < 0.01 && (zs.last - 681.0).abs < 0.01
    end
    refute_nil ramp, 'la cara rampa (hipotenusa 45° atrás) debe existir'
    assert ramp.normal.y.negative?, 'la rampa debe mirar hacia atrás (−y)'
    assert ramp.normal.z.positive?, 'la rampa debe mirar hacia arriba (+z)'

    # La cara frontal es UNA sola cara continua z 0..681: sin la costura
    # horizontal que el apilado caja+cuña dejaba en el plano de la banda.
    front = wedge_faces.find do |face|
      ring = face.points.map { |p| [p.x / MM, p.y / MM, p.z / MM] }
      ring.size == 4 && ring.all? { |p| (p[1] - 15.0).abs < 0.01 } &&
        (ring.map { |p| p[2] }.min - 0.0).abs < 0.01 && (ring.map { |p| p[2] }.max - 681.0).abs < 0.01
    end
    refute_nil front, 'la cara frontal debe ser UNA cara continua 0..681'
    seam_free = wedge_faces.none? do |face|
      ring = face.points.map { |p| [p.x / MM, p.y / MM, p.z / MM] }
      ring.size == 4 && ring.all? { |p| (p[2] - 668.0).abs < 0.01 }
    end
    assert seam_free, 'no debe existir cara interna en el plano de la banda (costura)'
  end

  # #1729: under the italian gola the upper front of a two-drawer cabinet
  # loses its top edge (top strip) and its bottom edge (between strip).
  def test_build_local_box_bevels_both_edges_of_the_upper_front
    definition = @model.definitions.add('test-double-bevel')
    top = { 'startMm' => [0.0, 0.0, 311.0], 'sizeMm' => [597.0, 13.0, 13.0], 'angleDeg' => 45.0, 'edge' => 'top_front' }
    bottom = top.merge('startMm' => [0.0, 0.0, 0.0], 'edge' => 'bottom_front')
    build = lambda do |bevels|
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 597, 18, 324, bevels: bevels, basis: IDENTITY_BASIS
      )
    end

    build.call([top, bottom])

    assert_equal 8, definition.entities.faces.size, 'one prism: 2 six-point sections + 6 sides'
    section = definition.entities.faces.find { |f| f.points.size == 6 }
    points = section.points.map { |p| [(p.y / MM).round(3), (p.z / MM).round(3)] }
    assert_equal [[0.0, 13.0], [0.0, 311.0], [13.0, 0.0], [13.0, 324.0], [18.0, 0.0], [18.0, 324.0]], points.sort
    assert_raises(ArgumentError) { build.call([top, top]) }
  end

  def test_build_local_box_bevel_follows_mirrored_basis
    definition = @model.definitions.add('test-beveled-door-mirrored')
    # Basis espejada: el atrás local es el FINAL de Y ⇒ banda y 2..15.
    bevel = {
      'startMm' => [0.0, 2.0, 668.0], 'sizeMm' => [596.0, 13.0, 13.0],
      'angleDeg' => 45.0, 'edge' => 'top_front',
      'profileId' => 'profile.gola-italiano.tira', 'boundary' => 'top'
    }

    Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
      definition, 596, 15, 681, bevels: [bevel], basis: MIRRORED_BASIS
    )

    section = definition.entities.faces
                        .select { |f| f.points.size == 5 }
                        .find { |f| f.points.all? { |p| (p.x - 0.0).abs < 1.0e-6 } }
    refute_nil section
    pts = section.points.map { |p| [p.x, p.y, p.z] }
    # Basis espejada: el frente local es el INICIO del eje Y ⇒ la esquina
    # cortada es la ATRÁS-superior (y=15, z=681); el frente (y=0) llega
    # lleno hasta 681 con el plano superior y 0..2.
    cut_present = pts.any? { |p| (p[1] - (15.0 * MM)).abs < 1.0e-6 && (p[2] - (681.0 * MM)).abs < 1.0e-6 }
    refute cut_present, 'con basis espejada la esquina cortada es la de fin de Y (atrás)'
    front_top = pts.any? { |p| (p[1] - 0.0).abs < 1.0e-6 && (p[2] - (681.0 * MM)).abs < 1.0e-6 }
    assert front_top, 'la cara frontal (inicio de Y) llega llena hasta arriba'
    flat_top = pts.any? { |p| (p[1] - (2.0 * MM)).abs < 1.0e-6 && (p[2] - (681.0 * MM)).abs < 1.0e-6 }
    assert flat_top, 'el plano superior conserva espesor−pata (2 al frente)'
  end

  def test_build_local_box_bevel_requires_published_basis
    definition = @model.definitions.add('test-beveled-door-no-basis')
    bevel = {
      'startMm' => [0.0, 2.0, 668.0], 'sizeMm' => [596.0, 13.0, 13.0],
      'angleDeg' => 45.0, 'edge' => 'top_front'
    }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 596, 15, 681, bevels: [bevel], basis: nil
      )
    end
  end

  def test_build_local_box_bevel_smaller_leg_builds_trapezoid_band
    definition = @model.definitions.add('test-beveled-door-trapezoid')
    # Patas desiguales (10 sobre banda de 12): el contrato 45° lo rechaza —
    # la banda del bevel es siempre cuadrada (pata Z == pata del borde).
    bevel = {
      'startMm' => [0.0, 3.0, 671.0], 'sizeMm' => [596.0, 12.0, 10.0],
      'angleDeg' => 45.0, 'edge' => 'top_front',
      'profileId' => 'profile.gola-italiano.tira', 'boundary' => 'top'
    }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 596, 15, 681, bevels: [bevel]
      )
    end
  end

  def test_build_local_box_bevel_requires_45_degrees
    definition = @model.definitions.add('test-60-bevel')
    bevel = {
      'startMm' => [0.0, 2.0, 668.0], 'sizeMm' => [596.0, 13.0, 13.0],
      'angleDeg' => 60.0, 'edge' => 'top_front'
    }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 596, 15, 681, bevels: [bevel]
      )
    end
  end

  def test_build_local_box_bevel_requires_equal_legs
    definition = @model.definitions.add('test-uneven-bevel')
    bevel = {
      'startMm' => [0.0, 2.0, 668.0], 'sizeMm' => [596.0, 13.0, 10.0],
      'angleDeg' => 45.0, 'edge' => 'top_front'
    }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 596, 15, 681, bevels: [bevel]
      )
    end
  end

  def test_build_local_box_notch_and_bevel_together_fail_loud
    definition = @model.definitions.add('test-notch-plus-bevel')
    notch = { 'startMm' => [541.0, 0.0, 100.0], 'sizeMm' => [19.0, 18.0, 10.0] }
    bevel = {
      'startMm' => [0.0, 2.0, 668.0], 'sizeMm' => [596.0, 13.0, 13.0],
      'angleDeg' => 45.0, 'edge' => 'top_front'
    }

    assert_raises(ArgumentError) do
      Granete::SketchUpExtension::Model::LocalGeometry.build_local_box(
        definition, 596, 15, 681, notches: [notch], bevels: [bevel]
      )
    end
  end

  # #1453 F2: the hardware proxy box renders centered IN-PLANE on the
  # definition origin (the mount point) and growing outward on Z — the same
  # convention web/Go AABB draw with. Boards keep the [0,dims] convention.
  def test_build_hardware_proxy_box_centers_in_plane_and_grows_outward
    definition = @model.definitions.add('test-hw-proxy')

    Granete::SketchUpExtension::Model::LocalGeometry.build_hardware_proxy_box(
      definition, [128, 32, 35]
    )

    points = definition.entities.faces.flat_map(&:vertices).map(&:position)
    xs = points.map(&:x)
    ys = points.map(&:y)
    zs = points.map(&:z)
    assert_in_delta(-64 * MM, xs.min, 1e-9, 'X must be centered on the origin')
    assert_in_delta 64 * MM, xs.max, 1e-9
    assert_in_delta(-16 * MM, ys.min, 1e-9)
    assert_in_delta 16 * MM, ys.max, 1e-9
    # The stub's pushpull does not model extrusion (every vertex stays on
    # the z=0 plane), so the outward span is not assertable here — the Z
    # convention (0..out, never below the mount face) is unchanged by #1453
    # F2 and lives in the segment coordinates. What F2 changed is in-plane:
    assert_in_delta 0, zs.min, 1e-9, 'the face sits on the mount plane'
  end
end
