# frozen_string_literal: true

require 'open3'
require 'json'
require_relative '../test_helper'

# #1583: runs the REAL granete-bay-insert.js harness («Inserto de este
# cajón») and guards its wiring: loaded after the child Inspector module in
# dialog.html and in the harness loader.
class GraneteBayInsertJsTest < Minitest::Test
  DIALOG_HTML = File.expand_path('../../src/granete_for_sketchup/resources/dialog.html', __dir__)
  LOADER = File.expand_path('../js/support/dialog_scripts.js', __dir__)

  def test_real_javascript_bay_insert_harness_executes_and_passes
    stdout, stderr, status = Open3.capture3('node', File.expand_path('../js/granete_bay_insert_test.js', __dir__))
    assert status.success?, "bay insert harness failed: #{stderr}\n#{stdout}"
    result = JSON.parse(stdout)
    assert_equal true, result['success']
    assert_operator result['testsPassed'], :>=, 6
  end

  def test_module_is_loaded_after_the_child_inspector
    html = File.read(DIALOG_HTML)
    child = html.index('js/granete-inspector-child.js')
    bay = html.index('js/granete-bay-insert.js')
    assert child && bay && bay > child, 'granete-bay-insert.js loads after granete-inspector-child.js'
    assert_includes File.read(LOADER), 'granete-bay-insert.js'
  end
end
