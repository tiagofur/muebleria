# frozen_string_literal: true

require 'json'
require 'open3'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/ui/bridges/grip_run_break_bridge'

# #1584 slice 3 — «Cortar la gola». The bridge records the furniture's gola
# run breaks in its intent (and the authoring-dirty flag) inside ONE undoable
# operation; it never touches geometry. Unknown sides fail closed.
class GripRunBreakBridgeTest < Minitest::Test
  class FakeModel
    attr_reader :operations

    def initialize
      @operations = []
    end

    def start_operation(name, _disable_ui)
      @operations << [:start, name]
    end

    def commit_operation
      @operations << [:commit]
    end

    def abort_operation
      @operations << [:abort]
    end
  end

  class FakeStore
    attr_reader :writes

    def initialize(metadata, fail_write: false)
      @metadata = metadata
      @writes = []
      @fail_write = fail_write
    end

    def read(_entity)
      @metadata
    end

    def write(_entity, payload)
      raise 'disco lleno' if @fail_write

      @writes << payload
    end
  end

  class FakeDialog
    attr_reader :scripts

    def initialize
      @scripts = []
    end

    def execute_script(script)
      @scripts << script
    end

    def last_result
      JSON.parse(@scripts.last[/onGripRunBreaksResult\((.*)\)\z/m, 1])
    end
  end

  class Host
    include Granete::SketchUpExtension::UserInterface::GripRunBreakBridge

    attr_reader :active_model

    def initialize(model, store, entity)
      @active_model = model
      @store = store
      @entity = entity
      @metadata_store_factory = ->(_model) { store }
      @logger = Struct.new(:events) { def error(*args) = (events << args) }.new([])
    end

    def find_target_furniture_entity(_instance_id)
      @entity
    end

    def execute_bridge(dialog, method, payload)
      dialog.execute_script("window.GraneteDialog.#{method}(#{JSON.generate(payload)})")
    end
  end

  def metadata
    { 'identity' => { 'instanceRef' => 'ref-1' },
      'intent' => { 'parameters' => { 'widthMm' => 600 }, 'materialChoices' => { 'INTERIOR' => 'm-1' } } }
  end

  def test_records_canonical_breaks_in_one_undoable_operation
    model = FakeModel.new
    store = FakeStore.new(metadata)
    dialog = FakeDialog.new
    Host.new(model, store, Object.new).handle_set_grip_run_breaks(
      dialog, JSON.generate('instanceId' => 'ref-1', 'breaks' => %w[right left right])
    )

    assert_equal({ 'success' => true, 'instanceId' => 'ref-1', 'breaks' => %w[left right] }, dialog.last_result)
    assert_equal [[:start, 'Cortar Gola'], [:commit]], model.operations
    written = store.writes.last
    assert_equal %w[left right], written.dig('intent', 'gripRunBreaks')
    assert_equal true, written['authoringDirty']
    # The rest of the intent survives verbatim (no resolve, no geometry).
    assert_equal({ 'widthMm' => 600 }, written.dig('intent', 'parameters'))
    assert_equal({ 'INTERIOR' => 'm-1' }, written.dig('intent', 'materialChoices'))
  end

  def test_empty_list_clears_the_breaks
    store = FakeStore.new(metadata.merge('intent' => { 'gripRunBreaks' => ['left'] }))
    dialog = FakeDialog.new
    Host.new(FakeModel.new, store, Object.new).handle_set_grip_run_breaks(
      dialog, JSON.generate('instanceId' => 'ref-1', 'breaks' => [])
    )

    assert_equal true, dialog.last_result['success']
    assert_equal [], store.writes.last.dig('intent', 'gripRunBreaks')
  end

  def test_unknown_side_fails_closed_without_writing
    model = FakeModel.new
    store = FakeStore.new(metadata)
    dialog = FakeDialog.new
    Host.new(model, store, Object.new).handle_set_grip_run_breaks(
      dialog, JSON.generate('instanceId' => 'ref-1', 'breaks' => ['top'])
    )

    assert_equal false, dialog.last_result['success']
    assert_match(/desconocido/, dialog.last_result['error'])
    assert_empty store.writes
    assert_empty model.operations
  end

  def test_other_furniture_is_never_written
    store = FakeStore.new(metadata)
    dialog = FakeDialog.new
    Host.new(FakeModel.new, store, Object.new).handle_set_grip_run_breaks(
      dialog, JSON.generate('instanceId' => 'ref-2', 'breaks' => ['left'])
    )

    assert_equal false, dialog.last_result['success']
    assert_empty store.writes
  end

  def test_write_failure_aborts_the_operation
    model = FakeModel.new
    store = FakeStore.new(metadata, fail_write: true)
    dialog = FakeDialog.new
    Host.new(model, store, Object.new).handle_set_grip_run_breaks(
      dialog, JSON.generate('instanceId' => 'ref-1', 'breaks' => ['left'])
    )

    assert_equal false, dialog.last_result['success']
    assert_equal [[:start, 'Cortar Gola'], [:abort]], model.operations
  end

  def test_real_javascript_card_harness_executes_and_passes
    harness = File.expand_path('../js/granete_grip_run_break_test.js', __dir__)
    stdout, stderr, status = Open3.capture3('node', harness)
    assert status.success?, "grip run break harness failed: #{stderr}\n#{stdout}"
    result = JSON.parse(stdout)
    assert_equal true, result['success']
    assert_operator result['testsPassed'], :>=, 7
  end

  def test_card_module_is_loaded_and_wired_in_the_dialog
    html = File.read(File.expand_path('../../src/granete_for_sketchup/resources/dialog.html', __dir__))
    inspector = html.index('js/granete-inspector.js')
    card = html.index('js/granete-grip-run-break.js')
    assert card && inspector, 'dialog.html loads granete-grip-run-break.js'
    assert_includes html, 'id="inspector-grip-run-card"'
    assert_includes html, 'onGripRunBreaksResult'
    assert_includes File.read(File.expand_path('../js/support/dialog_scripts.js', __dir__)), 'granete-grip-run-break.js'
  end
end
