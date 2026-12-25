# frozen_string_literal: true

require 'json'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/library/catalog_provider'
require_relative '../../src/granete_for_sketchup/library/layout_contract'
require_relative '../../src/granete_for_sketchup/library/authoring_resolve_contract'

# #1861 — the shared resolve target of an existing furniture and the pure
# rules that apply the designer's in-furniture edits over a fresh base.
class FurnitureAuthoringTest < Minitest::Test
  Library = Granete::SketchUpExtension::Library
  Edits = Library::AuthoringEdits
  Board = Struct.new(:component_instance_id, :component_definition_id, :translation, :authoring_axis, :role)
  Base = Struct.new(:boards, :placements)

  DEFINITION = {
    'furniture_definition_id' => 'def-1',
    'parameters' => [{ 'name' => 'shelfCount',
                       'binding' => { 'kind' => 'componentQuantity', 'componentId' => 'shelf' } }]
  }.freeze

  def shelf(id, height, depth: 18.0)
    Board.new(id, 'mod-shelf', [18.0, depth, height], 'z', 'INTERIOR')
  end

  def door
    Board.new('door-1', 'st-door', [2.0, 560.0, 2.0], nil, 'PUERTA')
  end

  def placement(id, host, offset = [10.0, 20.0])
    { 'hardwarePlacementId' => id, 'catalogHardwareId' => 'hw', 'hostComponentInstanceId' => host,
      'anchorFace' => 'front', 'offsetMm' => offset, 'rotationDeg' => { 'z' => 90.0 } }
  end

  def move(base, edits, id, translation, mutation = 'move_component', new_id = nil)
    Edits.with_component_mutation(base, edits, DEFINITION, id, mutation, translation, new_id)
  end

  def test_only_the_edited_axis_is_remembered_and_the_rest_follows_the_definition
    edits = move(Base.new([door, shelf('s1', 150.0)], []), Edits.empty, 's1', [18.0, 18.0, 520.0])
    assert_equal [nil, nil, 520.0], edits['components']['mod-shelf'].first['positionMm']

    deeper = Edits.compose(Base.new([door, shelf('s1', 170.0, depth: 30.0)], []), edits, DEFINITION)
    moved = deeper.components.find { |entry| entry['componentInstanceId'] == 's1' }
    assert_equal [18.0, 30.0, 520.0], moved['transform']['translationMm']
    refute deeper.components.find { |entry| entry['componentInstanceId'] == 'door-1' }.key?('transform')
  end

  def test_an_explicit_off_axis_position_is_kept
    edits = move(Base.new([shelf('s1', 150.0)], []), Edits.empty, 's1', [18.0, 60.0, 150.0])
    assert_equal [nil, 60.0, 150.0], edits['components']['mod-shelf'].first['positionMm']
  end

  # The server hands default slots by ID order: moving one of two shelves
  # would otherwise shift the other one.
  def test_siblings_are_pinned_where_they_are
    edits = move(Base.new([shelf('s1', 200.0), shelf('s2', 400.0)], []), Edits.empty, 's1', [18.0, 18.0, 90.0])
    positions = edits['components']['mod-shelf'].to_h { |entry| entry.values_at('componentInstanceId', 'positionMm') }
    assert_equal({ 's1' => [nil, nil, 90.0], 's2' => [nil, nil, 400.0] }, positions)
  end

  def test_hardware_follows_its_host_occurrence
    base = Base.new([door, shelf('s1', 150.0)], [placement('door-1-hw-0', 'door-1'), placement('s1-hw-0', 's1')])
    added = move(base, Edits.empty, 's1', [18.0, 18.0, 420.0], 'add_component', 'ci-1')
    composition = Edits.compose(base, added, DEFINITION, reconcile: false)
    assert_equal %w[ci-1-hw-0 door-1-hw-0 s1-hw-0],
                 composition.hardware_placements.map { |entry| entry['hardwarePlacementId'] }.sort
    assert(composition.hardware_placements.all? { |entry| entry['rotationDeg'] == { 'z' => 90.0 } })

    removed = move(base, Edits.empty, 's1', nil, 'remove_component')
    composition = Edits.compose(base, removed, DEFINITION, reconcile: false)
    assert_equal(['door-1-hw-0'], composition.hardware_placements.map { |entry| entry['hardwarePlacementId'] })
    assert_equal(['door-1'], composition.components.map { |entry| entry['componentInstanceId'] })
  end

  def test_hardware_overrides_accumulate_on_the_fresh_placement
    edits = Edits.with_hardware_override(Edits.empty, 'h1', 'offsetMm' => [10.0, 90.0])
    edits = Edits.with_hardware_override(edits, 'h1', 'catalogHardwareId' => 'hw-new')
    edits = Edits.with_hardware_override(edits, 'gone', 'offsetMm' => [1.0, 1.0])
    composed = Edits.compose(Base.new([door], [placement('h1', 'door-1')]), edits, DEFINITION).hardware_placements
    assert_equal 1, composed.length
    assert_equal ['hw-new', [10.0, 90.0]], composed.first.values_at('catalogHardwareId', 'offsetMm')
  end

  def test_a_count_without_quantity_parameter_is_the_edited_set
    definition = { 'furniture_definition_id' => 'def-1', 'parameters' => [] }
    base = Base.new([shelf('s1', 150.0)], [])
    added = Edits.with_component_mutation(base, Edits.empty, definition, 's1', 'add_component',
                                          [18.0, 18.0, 420.0], 'ci-1')
    assert_equal(%w[s1 ci-1], Edits.compose(base, added, definition).components.map { |c| c['componentInstanceId'] })
  end

  # #1863 — the backend manufactures exactly what the plugin shows.
  def test_compose_matches_the_backend
    path = File.expand_path('../../../../contracts/designInnerEdits.contract.json', __dir__)
    JSON.parse(File.read(path, encoding: 'UTF-8'))['scenarios'].each do |scenario|
      composition = Edits.compose(contract_base(scenario), contract_edits(scenario),
                                  contract_definition(scenario))
      pieces = composition.components.map do |entry|
        { 'ID' => entry['componentInstanceId'], 'Definition' => entry['componentDefinitionId'],
          'TranslationMm' => entry.dig('transform', 'translationMm') }
      end
      assert_equal scenario['Pieces'], pieces.sort_by { |entry| entry['ID'] }, scenario['Name']
      placed = composition.hardware_placements.map do |entry|
        { 'ID' => entry['hardwarePlacementId'], 'Host' => entry['hostComponentInstanceId'],
          'Hardware' => entry['catalogHardwareId'], 'OffsetMm' => entry['offsetMm'] }
      end
      assert_equal scenario['Placed'], placed.sort_by { |entry| entry['ID'] }, scenario['Name']
    end
  end

  # The backend stores the set in snake_case.
  def contract_edits(scenario)
    json = JSON.generate(scenario['Edits'])
    { 'component_instance_id' => 'componentInstanceId', 'position_mm' => 'positionMm',
      'catalog_hardware_id' => 'catalogHardwareId', 'offset_mm' => 'offsetMm' }.each do |wire, own|
      json = json.gsub(%("#{wire}"), %("#{own}"))
    end
    Edits.normalize(JSON.parse(json))
  end

  def contract_base(scenario)
    boards = scenario['Boards'].map do |board|
      Board.new(board['ID'], board['Definition'], board['TranslationMm'], 'z', nil)
    end
    placements = scenario['Hardware'].map do |entry|
      { 'hardwarePlacementId' => entry['ID'], 'hostComponentInstanceId' => entry['Host'],
        'catalogHardwareId' => entry['Hardware'], 'offsetMm' => entry['OffsetMm'] }
    end
    Base.new(boards, placements)
  end

  def contract_definition(scenario)
    binding = { 'kind' => 'componentQuantity', 'componentId' => 'comp-shelf' }
    { 'parameters' => scenario['QuantityBound'] ? [{ 'name' => 'shelfCount', 'binding' => binding }] : [] }
  end

  class RecordingProvider
    attr_reader :base_call, :request

    def initialize(snapshot)
      @snapshot = snapshot
    end

    def catalog_revision
      'rev-9'
    end

    def authoring_base(*args)
      @base_call = args
      Struct.new(:layout, :normalized_snapshot).new(Struct.new(:boards, :hardware).new([], []), @snapshot)
    end

    def resolve_authoring(request)
      @request = request
    end
  end

  def target(authoring, metadata, design_id)
    authoring.target(definition: DEFINITION, parameters: {}, material_choices: {}, metadata: metadata,
                     design_id: design_id)
  end

  def test_target_carries_design_and_own_identity_into_every_request
    provider = RecordingProvider.new('hardwarePlacements' => [placement('invisible', 'door-1')])
    authoring = Library::FurnitureAuthoring.new(catalog_provider: provider)
    unit = target(authoring, { 'identity' => { 'furnitureInstanceId' => 'fi-1', 'designId' => 'design-1' } },
                  'design-1')
    base = authoring.base(unit)
    assert_equal ['def-1', {}, {}, 'design-1', 'fi-1'], provider.base_call

    authoring.submit(authoring.furniture_request(unit, Edits.compose(base, unit.edits, DEFINITION)),
                     message_id: 'm', idempotency_key: 'k')
    furniture = provider.request['furniture']
    assert_equal %w[design-1 fi-1 rev-9], furniture.values_at('designId', 'furnitureInstanceId', 'catalogRevision')
    assert_equal ['invisible'], furniture['hardwarePlacements'].map { |entry| entry['hardwarePlacementId'] },
                 'hardware without a preview stays in the request'
  end

  def test_identity_of_another_design_or_without_design_is_never_sent
    authoring = Library::FurnitureAuthoring.new(catalog_provider: RecordingProvider.new({}))
    metadata = { 'identity' => { 'furnitureInstanceId' => 'fi-1', 'designId' => 'other' } }
    assert_nil target(authoring, metadata, 'design-1').furniture_instance_id
    assert_nil target(authoring, metadata, nil).furniture_instance_id
  end

  def test_edits_of_another_definition_are_not_applied
    authoring = Library::FurnitureAuthoring.new(catalog_provider: RecordingProvider.new({}))
    metadata = { 'intent' => { 'furnitureDefinitionId' => 'old' },
                 'authoringEdits' => { 'hardware' => { 'h1' => { 'offsetMm' => [1, 2] } } } }
    assert Edits.empty?(target(authoring, metadata, nil).edits)
  end
end
