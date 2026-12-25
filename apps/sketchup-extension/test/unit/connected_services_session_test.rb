# frozen_string_literal: true

require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/logging'
require_relative '../../src/granete_for_sketchup/auth/provider'
require_relative '../../src/granete_for_sketchup/transport/adapter'
require_relative '../../src/granete_for_sketchup/connection/model_binding'
require_relative '../../src/granete_for_sketchup/connection/project_furniture'
require_relative '../../src/granete_for_sketchup/connection/design_publish'
require_relative '../../src/granete_for_sketchup/connection/commercial_projection'
require_relative '../../src/granete_for_sketchup/connection/project_bootstrap'
require_relative '../../src/granete_for_sketchup/connection/initial_quote'

# Every connected service tells a refused session from a missing network with
# its own typed error, never with an untyped exception.
class ConnectedServicesSessionTest < Minitest::Test
  C = Granete::SketchUpExtension::Connection
  ID = '11111111-1111-4111-8111-111111111111'

  CALLS = {
    C::ModelBinding => :list_projects.to_proc,
    C::ProjectFurniture => ->(service) { service.get_working_copy(ID) },
    C::DesignPublish => ->(service) { service.prepare_publish(ID, manifest: {}, idempotency_key: 'k') },
    C::CommercialProjection => ->(service) { service.fetch(ID, ID) },
    C::ProjectBootstrap => :customers.to_proc,
    C::InitialQuote => lambda do |service|
      service.create(project_id: ID, design_id: ID, working_version: 'v', working_fingerprint: 'f',
                     idempotency_key: 'k')
    end
  }.freeze

  def kind_for(area, call, error)
    auth = Object.new
    auth.define_singleton_method(:configured?) { true }
    auth.define_singleton_method(:authorization_header) { raise error }
    service = area::Service.new(transport: Object.new, auth_provider: auth,
                                logger: Granete::SketchUpExtension::SafeLogger.new(sink: StringIO.new))
    assert_raises(area::Service::Error) { call.call(service) }
  end

  def test_refused_session_and_missing_network_are_typed
    CALLS.each do |area, call|
      refused = kind_for(area, call, Granete::SketchUpExtension::Auth::NotConfiguredError.new('volvé a vincularlo'))
      assert_equal [:unauthenticated, 'volvé a vincularlo'], [refused.kind, refused.message], area.name
      offline = kind_for(area, call, Granete::SketchUpExtension::Transport::RequestError.new('x'))
      assert_equal :unreachable, offline.kind, area.name
    end
  end
end
