# frozen_string_literal: true

require 'json'
require 'minitest/mock'
require_relative '../test_helper'
%w[
  identity logging metadata/store library/authoring_edits connection/model_binding
  connection/transform_contract connection/position_journal connection/managed_furniture
  connection/project_furniture_opening_contract connection/inner_edits_contract
  connection/project_furniture_contract connection/host_reconciliation connection/host_restore
  connection/panel_state connection/project_furniture connection/design_sync connection/undone_authoring
  connection/design_publish connection/position_sync_coordinator model/room_walls
  host/position_sync_observer host/undo_observer
].each { |path| require_relative "../../src/granete_for_sketchup/#{path}" }

# #1883 — Undo/Redo after a successful synchronization. Undo is simulated by
# restoring the drawn the furniture had, which is what SketchUp does.
class UndoneAuthoringTest < Minitest::Test
  C = Granete::SketchUpExtension::Connection
  F = C::ProjectFurniture
  STORE = Granete::SketchUpExtension::Metadata::Store
  EDITS = Granete::SketchUpExtension::Library::AuthoringEdits::METADATA_KEY
  PROJECT = '41000000-0000-0000-0000-000000000001'
  DESIGN = '52000000-0000-0000-0000-000000000001'
  REVISION = '53000000-0000-0000-0000-000000000001'
  DEFINITION = '50000000-0000-0000-0000-0000000000d1'
  FI = '51000000-0000-0000-0000-0000000000f1'
  INNER = { 'components' => {}, 'hardware' => { 'h1' => { 'offsetMm' => [1.0, 2.0] } } }.freeze

  class Model < SketchupStub::ModelStub
    include SketchupStub::AttributeContainer
  end

  class Quiet
    def info(*, **); end
    def warn(*, **); end
    def error(*, **); end
  end

  # The one server: versioned writes, and lineage like the backend's.
  class Server
    attr_reader :items, :writes

    def initialize
      @items = []
      @version = 1
      @writes = 0
    end

    def list_project_furniture(_project_id)
      [F::Contract::Instance.new(id: FI, project_id: PROJECT, furniture_definition_id: DEFINITION,
                                 origin: 'design', lifecycle_status: 'active')]
    end

    def get_working_copy(_design_id)
      F::Contract::WorkingCopy.new(design_id: DESIGN, project_id: PROJECT, base_revision_id: REVISION,
                                   updated_at: "v#{@version}", items: @items.map(&:dup))
    end

    def update_working_copy(design_id, items:, expected_working_version:, **)
      raise 'stale write' unless expected_working_version == "v#{@version}"

      @writes += 1
      @version += 1
      @items = items.map(&:dup)
      get_working_copy(design_id)
    end

    # Another computer edits the furniture.
    def edit_elsewhere(**fields)
      @version += 1
      fields.each { |name, value| item[name] = value }
    end

    def item
      @items.first
    end
  end

  def setup
    @model = Model.new
    @server = Server.new
    @bindings = ->(model) { C::ModelBinding::Store.new(model) }
    @bindings.call(@model).write!(
      C::ModelBinding::Binding.new(project_id: PROJECT, design_id: DESIGN, base_revision_id: REVISION)
    )
    @drawn = ->(model) { STORE.new(model) }
    @memory = C::UndoneAuthoring.new(binding_store_factory: @bindings, metadata_store_factory: @drawn)
    @shared = { model_provider: -> { @model }, binding_store_factory: @bindings, metadata_store_factory: @drawn,
                undone_authoring: @memory, logger: Quiet.new }
    @reconciliation = F::HostReconciliation.new(**@shared, service: @server)
    @synchronizer = C::DesignSync::Synchronizer.new(**@shared, service: @server, model_binding_service: nil)
    @changes = 0
    @observer = Granete::SketchUpExtension::Host::UndoObserver.new(memory: @memory, on_change: ->(_m) { @changes += 1 })
    @entity = draw
    assert sync['ok']
  end

  def test_undo_and_redo_of_each_kind_of_edit_reach_the_design
    {
      parameters: [->(m) { m['intent']['parameters']['widthMm'] = 750 }, ->(i) { i.parameters['widthMm'] }, 600, 750],
      materials: [->(m) { m['intent']['materialChoices'] = { 'FRONT' => 'mat-b' } },
                  ->(i) { i.material_choices['FRONT'] }, 'mat-a', 'mat-b'],
      inner: [->(m) { m[EDITS] = INNER }, ->(i) { (i.inner_edits || {}).fetch('hardware', {}).keys }, [], ['h1']]
    }.each do |kind, (change, read, original, edited)|
      before = drawn
      edit(&change)
      assert sync['ok'], kind
      after = drawn
      assert_equal edited, read.call(@server.item), kind

      undo_to(before)
      assert pending?, "#{kind}: the panel must show it as pending"
      assert_equal [FI], sync['changes']['updated'], kind
      assert_equal original, read.call(@server.item), kind
      refute pending?, kind
      assert_equal before, drawn, "#{kind}: nothing is written, Redo survives"

      redo_to(after)
      assert_equal [FI], sync['changes']['updated'], kind
      assert_equal edited, read.call(@server.item), kind
      undo_to(before)
      assert sync['ok']
    end
  end

  def test_undo_restores_the_material_lineage_the_design_had
    @server.edit_elsewhere(material_choice_modes: { 'FRONT' => 'design' })
    @reconciliation.projection
    before = drawn
    edit do |m|
      m['intent']['materialChoices'] = { 'FRONT' => 'mat-b' }
      m['intent']['materialChoiceModes'] = { 'FRONT' => 'override' }
    end
    assert sync['ok']
    assert_equal({ 'FRONT' => 'override' }, @server.item.material_choice_modes)

    undo_to(before)
    assert sync['ok']
    assert_equal({ 'FRONT' => 'design' }, @server.item.material_choice_modes)
  end

  def test_publishing_after_undo_freezes_the_drawing
    before = synchronized_edit
    undo_to(before)

    publish
    assert_equal 600, @server.item.parameters['widthMm']
  end

  def test_undo_never_overwrites_another_computer
    before = synchronized_edit
    @server.edit_elsewhere(parameters: { 'widthMm' => 800 })
    undo_to(before)

    assert_conflict_everywhere
  end

  def test_a_mark_revived_by_undo_never_overwrites_another_computer
    edit { |m| m['intent']['parameters']['widthMm'] = 750 }
    marked = drawn
    assert sync['ok']
    @server.edit_elsewhere(parameters: { 'widthMm' => 800 })
    undo_to(marked)

    assert_conflict_everywhere
  end

  def test_editing_again_after_the_conflict_is_a_new_decision
    before = synchronized_edit
    @server.edit_elsewhere(parameters: { 'widthMm' => 800 })
    undo_to(before)
    edit { |m| m['intent']['parameters']['widthMm'] = 700 }

    assert sync['ok']
    assert_equal 700, @server.item.parameters['widthMm']
  end

  def test_a_revived_mark_waits_for_redo_and_is_cleared_afterwards
    edit { |m| m['intent']['parameters']['widthMm'] = 750 }
    marked = drawn
    assert sync['ok']
    undo_to(marked)
    refute pending?
    assert sync['ok']
    assert_equal marked, drawn, 'clearing it now would drop the Redo'

    @observer.onTransactionCommit(@model)
    assert sync['ok']
    refute drawn.key?('authoringDirty')
  end

  def test_a_stale_file_keeps_the_server_values
    @server.edit_elsewhere(parameters: { 'widthMm' => 800 })
    assert sync['ok']
    assert_equal 800, @server.item.parameters['widthMm']

    @observer.onTransactionUndo(@model) # undoing something else
    assert sync['ok']
    publish
    assert_equal 800, @server.item.parameters['widthMm']
    assert_equal 0, @changes
  end

  def test_a_newly_opened_document_does_not_inherit_the_memory
    before = synchronized_edit
    @memory.forget(@model)
    undo_to(before)

    assert sync['ok']
    assert_equal 750, @server.item.parameters['widthMm']
  end

  def test_moving_is_not_a_change_from_another_computer
    before = synchronized_edit
    @server.edit_elsewhere(transform: { 'translation_mm' => [500.0, 0.0, 0.0], 'rotation_deg' => [0.0, 0.0, 0.0] })
    undo_to(before)

    assert sync['ok']
    assert_equal 600, @server.item.parameters['widthMm']
  end

  def test_the_position_sync_never_sends_undone_inner_edits_on_its_own
    edit { |m| m[EDITS] = INNER }
    assert sync['ok']
    before = drawn
    edit { |m| m.delete(EDITS) }
    assert sync['ok']
    coordinator = C::PositionSyncCoordinator.new(**@shared, service: @server, host_reconciliation: @reconciliation)
    coordinator.rebind(@model)
    undo_to(before)
    @entity.transformation = Geom::Transformation.translation(Geom::Vector3d.new(10, 0, 0))
    coordinator.sync_moved_entities(@model)

    refute_equal 0.0, @server.item.transform['translation_mm'].first
    assert Granete::SketchUpExtension::Library::AuthoringEdits.empty?(@server.item.inner_edits)
  end

  def test_the_observer_follows_the_active_model_and_detaches
    log = []
    models = Array.new(2) do |index|
      Object.new.tap do |model|
        model.define_singleton_method(:add_observer) { |_o| log << "add#{index}" }
        model.define_singleton_method(:remove_observer) { |_o| log << "remove#{index}" }
      end
    end
    models.each { |model| 2.times { @observer.rebind(model) } }
    @observer.detach

    assert_equal %w[add0 remove0 add1 remove1], log
  end

  private

  def assert_conflict_everywhere
    writes = @server.writes
    result = sync
    assert_equal 'undo_conflict', result['code']
    assert_includes result['reason'], 'Gabinete'
    assert pending?
    assert_equal 'undo_conflict', publish['code']
    assert_equal writes, @server.writes, 'nothing may be written'
    assert_equal 800, @server.item.parameters['widthMm']
  end

  def synchronized_edit
    before = drawn
    edit { |m| m['intent']['parameters']['widthMm'] = 750 }
    assert sync['ok']
    assert_equal 750, @server.item.parameters['widthMm']
    before
  end

  def draw
    entity = @model.entities.add_instance(@model.definitions.add('Gabinete'), Geom::Transformation.new)
    STORE.new(@model).write(
      entity,
      'namespace' => 'com.granete.sketchup_extension', 'metadataVersion' => 1, 'kind' => 'furnitureInstance',
      'identity' => { 'instanceRef' => FI, 'furnitureInstanceId' => FI, 'projectId' => PROJECT, 'designId' => DESIGN },
      'intent' => { 'furnitureDefinitionId' => DEFINITION, 'parameters' => { 'widthMm' => 600 },
                    'materialChoices' => { 'FRONT' => 'mat-a' } }
    )
    entity
  end

  def drawn
    STORE.new(@model).read(@entity)
  end

  def edit
    changed = drawn
    yield changed
    @observer.onTransactionCommit(@model)
    STORE.new(@model).write(@entity, changed.merge('authoringDirty' => true))
  end

  def undo_to(state)
    STORE.new(@model).write(@entity, state)
    @observer.onTransactionUndo(@model)
  end

  def redo_to(state)
    STORE.new(@model).write(@entity, state)
    @observer.onTransactionRedo(@model)
  end

  def pending?
    @reconciliation.projection['items'].first['authoringDirty']
  end

  def sync
    connected = { 'ok' => true, 'binding' => @bindings.call(@model).read }
    F::PlacementGuards.stub(:placement_context, connected) { @synchronizer.synchronize_design }
  end

  # Only the working-copy half matters here: the stub model cannot export.
  def publish
    resolver = Object.new
    resolver.define_singleton_method(:validate_model) { |*, **| { 'valid' => true } }
    C::DesignPublish::Publisher.new(
      **@shared, duplicate_resolver: resolver, service: nil, working_copy_service: @server,
                 host_reconciliation: @reconciliation, base_advancer: nil, room_geometry_provider: ->(_m) {}
    ).publish
  end
end
