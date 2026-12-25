# frozen_string_literal: true

require 'json'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/connection/transform_contract'
require_relative '../../src/granete_for_sketchup/connection/project_furniture_opening_contract'
require_relative '../../src/granete_for_sketchup/connection/project_furniture_contract'
require_relative '../../src/granete_for_sketchup/connection/design_sync'

class WorkingCopyContractTest < Minitest::Test
  FIXTURE_PATH = File.expand_path('../../../../contracts/sketchupWorkingCopyUpdate.contract.json', __dir__)
  PF = Granete::SketchUpExtension::Connection::ProjectFurniture
  Entity = Struct.new(:transformation)

  def test_ruby_payload_matches_shared_generated_contract_boundary
    fixture = JSON.parse(File.read(FIXTURE_PATH))
    entity = Entity.new(Geom::Transformation.new)
    locator = { 'kind' => 'sketchup_persistent_id', 'value' => '4242' }

    fixture.fetch('scenarios').each do |scenario|
      expected = scenario.fetch('request')
      expected_item = expected.fetch('items').first
      item = PF::WorkingCopyMerger.new_working_item(
        expected_item.fetch('furniture_instance_id'), entity, scenario.fetch('intent'), locator,
        inner_edits: PF::InnerEditsContract.from_metadata(scenario)
      )
      actual = {
        'base_revision_id' => expected.fetch('base_revision_id'),
        'expected_working_version' => expected.fetch('expected_working_version'),
        'items' => [item.to_contract_h]
      }
      # #784 R2/R3: the caller-side merge may carry the durable Design
      # defaults — the boundary echoes them verbatim when present.
      actual['authoring_defaults'] = expected['authoring_defaults'] if expected.key?('authoring_defaults')

      assert_equal expected, actual, scenario.fetch('id')
    end
  end

  def test_working_item_material_choice_modes_enforces_full_key_parity_with_material_choices
    item = PF::Contract::WorkingItem.new(
      furniture_instance_id: 'fi-1',
      material_choices: { 'INTERIOR' => 'mat-1', 'FRENTES' => 'mat-2' },
      material_choice_modes: { 'INTERIOR' => 'design' }
    )
    contract_h = item.to_contract_h
    assert_equal({ 'INTERIOR' => 'design', 'FRENTES' => 'override' }, contract_h['material_choice_modes'])

    # Absent or empty modes do not emit the key: the backend preserves
    # the persisted lineage when the statement is absent entirely.
    item.material_choice_modes = nil
    refute item.to_contract_h.key?('material_choice_modes')

    item.material_choice_modes = {}
    refute item.to_contract_h.key?('material_choice_modes')

    # Obsolete roles in modes not in material_choices are pruned
    item.material_choice_modes = { 'INTERIOR' => 'override', 'DELETED_ROLE' => 'design' }
    assert_equal({ 'INTERIOR' => 'override', 'FRENTES' => 'override' }, item.to_contract_h['material_choice_modes'])
  end

  # #1272 — an item written by the pre-fix intent store carries a NULL
  # definition while its placed entity holds the placement's intent: the
  # next merge repairs ONLY the absent fields and never overwrites a
  # server-authored value (#810 rule A intact).
  def test_merge_backfills_absent_definition_from_entity_intent
    item = PF::Contract::WorkingItem.new(furniture_instance_id: 'fi-1272')
    working = PF::Contract::WorkingCopy.new(items: [item])
    entity = Entity.new(Geom::Transformation.new)
    intent = { 'furnitureDefinitionId' => 'def-1272', 'definitionVersion' => 3 }

    merged = PF::WorkingCopyMerger.merge(working, 'fi-1272', entity, intent: intent,
                                                                     locator: nil)
    assert_equal 1, merged.length
    assert_equal 'def-1272', merged.first.furniture_definition_id
    assert_equal 3, merged.first.definition_version
  end

  def test_merge_never_overwrites_authored_definition
    item = PF::Contract::WorkingItem.new(furniture_instance_id: 'fi-1272',
                                         furniture_definition_id: 'def-server',
                                         definition_version: 7)
    working = PF::Contract::WorkingCopy.new(items: [item])
    entity = Entity.new(Geom::Transformation.new)
    intent = { 'furnitureDefinitionId' => 'def-intent', 'definitionVersion' => 2 }

    merged = PF::WorkingCopyMerger.merge(working, 'fi-1272', entity, intent: intent,
                                                                     locator: nil)
    assert_equal 'def-server', merged.first.furniture_definition_id
    assert_equal 7, merged.first.definition_version
  end

  # #1584 §15.4 — «Cortar la gola»: the authored breaks reach an existing
  # item only while the entity is authoring-dirty; absent keeps the server
  # value; the server shape parses canonical and fails closed.
  def test_grip_run_breaks_follow_the_authoring_intent
    shape = PF::Contract::WorkingCopyContract.normalize_working_item_shape!('grip_run_breaks' => ['right'])
    assert_equal ['right'], shape[:grip_run_breaks]
    server = PF::Contract::WorkingItem.new(furniture_instance_id: '51000000-0000-0000-0000-0000000000f1',
                                           grip_run_breaks: shape[:grip_run_breaks])
    working = PF::Contract::WorkingCopy.new(items: [server])
    entity = Entity.new(Geom::Transformation.new)

    kept = PF::WorkingCopyMerger.merge(working, server.furniture_instance_id, entity, intent: {}, authoring_dirty: true)
    assert_equal ['right'], kept.first.grip_run_breaks
    assert_equal ['right'], kept.first.to_contract_h['grip_run_breaks']

    authored = PF::WorkingCopyMerger.merge(working, server.furniture_instance_id, entity,
                                           intent: { 'gripRunBreaks' => %w[right left] }, authoring_dirty: true)
    assert_equal %w[left right], authored.first.grip_run_breaks

    cleared = PF::WorkingCopyMerger.merge(working, server.furniture_instance_id, entity,
                                          intent: { 'gripRunBreaks' => [] }, authoring_dirty: true)
    assert_equal [], cleared.first.to_contract_h['grip_run_breaks']

    not_dirty = PF::WorkingCopyMerger.merge(working, server.furniture_instance_id, entity,
                                            intent: { 'gripRunBreaks' => [] }, authoring_dirty: false)
    assert_equal ['right'], not_dirty.first.grip_run_breaks
  end

  # #1863 — what was edited inside the furniture.
  EDITED = { 'components' => { 'mod-shelf' => [{ 'componentInstanceId' => 's1', 'positionMm' => [nil, nil, 420] }] },
             'hardware' => {} }.freeze
  EDITED_WIRE = {
    'components' => { 'mod-shelf' => [{ 'component_instance_id' => 's1', 'position_mm' => [nil, nil, 420.0] }] }
  }.freeze
  NO_EDITS = { 'components' => {}, 'hardware' => {} }.freeze

  def merged_inner_edits(server_wire, local, dirty:, definition: 'def-1')
    server = PF::Contract::WorkingItem.new(furniture_instance_id: 'fi-1', furniture_definition_id: 'def-1',
                                           inner_edits: PF::InnerEditsContract.parse(server_wire))
    PF::WorkingCopyMerger.merge(
      PF::Contract::WorkingCopy.new(items: [server]), 'fi-1', Entity.new(Geom::Transformation.new),
      intent: { 'furnitureDefinitionId' => definition }, authoring_dirty: dirty, inner_edits: local
    ).first.to_contract_h['inner_edits']
  end

  def test_unsynchronized_inner_edits_replace_the_server_ones
    other = { 'hardware' => { 'h1' => { 'offset_mm' => [1, 2] } } }
    wire = merged_inner_edits(other, EDITED, dirty: true)
    assert PF::InnerEditsContract.equal?(PF::InnerEditsContract.parse(EDITED_WIRE), PF::InnerEditsContract.parse(wire))
    assert_equal({}, merged_inner_edits(EDITED_WIRE, NO_EDITS, dirty: true), 'the furniture is drawn without edits')
    assert_nil merged_inner_edits(nil, NO_EDITS, dirty: true)
  end

  def test_the_server_inner_edits_stand_when_nothing_is_pending
    other = { 'hardware' => { 'h1' => { 'offset_mm' => [1, 2] } } }
    assert_equal other, merged_inner_edits(other, EDITED, dirty: false)
    assert_equal EDITED_WIRE, merged_inner_edits(EDITED_WIRE, NO_EDITS, dirty: false)
  end

  # Furniture edited with a version that did not send them.
  def test_inner_edits_the_server_never_received_are_stated
    assert_equal 1, merged_inner_edits(nil, EDITED, dirty: false)['components'].length
    assert_nil merged_inner_edits(nil, EDITED, dirty: false, definition: 'another'),
               'edits of another definition never travel'
  end

  def test_inner_edits_equivalence_and_fail_closed_parse
    contract = PF::InnerEditsContract
    server = contract.parse(EDITED_WIRE)
    assert contract.equal?(server, EDITED)
    assert contract.equal?(server, nil)
    assert contract.equal?(nil, NO_EDITS)
    refute contract.equal?(nil, EDITED)
    refute contract.equal?(server, NO_EDITS)
    [[], { 'components' => [] }, { 'components' => { 'c' => [{}] } },
     { 'components' => { 'c' => [{ 'component_instance_id' => 's', 'position_mm' => [1, 2] }] } },
     { 'hardware' => { 'h' => {} } }, { 'hardware' => { 'h' => { 'offset_mm' => [1, nil] } } }].each do |raw|
      assert_raises(PF::Contract::ContractError, raw.inspect) { contract.parse(raw) }
    end
  end

  def test_grip_run_breaks_equivalence_and_fail_closed_parse
    eq = Granete::SketchUpExtension::Connection::DesignSync::ItemsEquivalence
    assert eq.grip_run_breaks_equal?(['right'], nil)
    assert eq.grip_run_breaks_equal?(%w[left right], %w[right left])
    refute eq.grip_run_breaks_equal?([], ['left'])
    assert_equal [], PF::GripRunBreaksContract.parse(nil)
    assert_raises(PF::Contract::ContractError) { PF::GripRunBreaksContract.parse(['top']) }
    assert_raises(PF::Contract::ContractError) { PF::GripRunBreaksContract.parse('left') }
  end
end
