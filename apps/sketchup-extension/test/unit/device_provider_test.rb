# frozen_string_literal: true

require 'stringio'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/logging'
require_relative '../../src/granete_for_sketchup/auth/provider'
require_relative '../../src/granete_for_sketchup/auth/device_provider'
require_relative '../../src/granete_for_sketchup/transport/adapter'
require_relative '../../src/granete_for_sketchup/transport/http_adapter'

# #460 SEC-6: the DeviceProvider owns the enrollment → exchange → token flow.
# These tests run hermetically: the secure secret storage is overridden (the
# real one touches the macOS Keychain / a restricted file) and every HTTP call
# answers from an in-memory transport double that records the requests.
class DeviceProviderTest < Minitest::Test
  class FakeTransport
    attr_reader :requests
    attr_accessor :base_url

    def initialize
      @requests = []
      @responses = {}
      @base_url = 'http://taller.local:8080/api'
    end

    def configured?
      !@base_url.nil?
    end

    # Registers the response for a request path.
    def respond_with(path, status, body = {})
      @responses[path] = { 'status' => status, 'body' => body }
    end

    def request(command, authorization_header: nil)
      @requests << command.merge('authorization_header' => authorization_header)
      response = @responses[command['path']]
      return { 'status' => 500, 'body' => {} } unless response

      response.merge('body' => response['body'].is_a?(Hash) ? response['body'].dup : response['body'])
    end
  end

  # Hermetic provider: the secure storage becomes an instance variable so the
  # tests never touch the host Keychain or the fallback file.
  class HermeticProvider < Granete::SketchUpExtension::Auth::DeviceProvider
    attr_accessor :stored_secret
    attr_reader :deleted

    def secure_store_secret(secret)
      @stored_secret = secret.to_s
    end

    def secure_read_secret
      @stored_secret.to_s.empty? ? nil : @stored_secret
    end

    def secure_delete_secret
      @deleted = true
      @stored_secret = ''
    end
  end

  def setup
    @logger = Granete::SketchUpExtension::SafeLogger.new(sink: StringIO.new)
    @transport = FakeTransport.new
    @store_path = File.join(Dir.mktmpdir('granete-device-test'), 'session.json')
    @provider = HermeticProvider.new(logger: @logger, transport: @transport, store_path: @store_path)
  end

  def teardown
    FileUtils.remove_entry(File.dirname(@store_path)) if File.directory?(File.dirname(@store_path))
  end

  def test_enroll_returns_code_and_persists_server_url
    @transport.respond_with('/auth/devices/enroll', 201,
                            'id' => 'enr-1', 'code' => 'K7M2QP', 'expires_at' => '2026-09-02T05:00:00Z')

    result = @provider.enroll('http://taller.local:8080/api', 'Mac del taller')

    assert_equal true, result['success']
    assert_equal 'K7M2QP', result['code']
    assert_equal 'enr-1', result['id']
    enroll_request = @transport.requests.find { |r| r['path'] == '/auth/devices/enroll' }
    refute_nil enroll_request
    assert_equal 'sketchup', enroll_request['body']['client_type']
    assert_equal 'Mac del taller', enroll_request['body']['display_name']
    assert_equal 'http://taller.local:8080/api', @transport.base_url
    assert_equal 'http://taller.local:8080/api', @provider.status['server_url']
  end

  def test_enroll_server_rejection_reports_spanish_error
    @transport.respond_with('/auth/devices/enroll', 503)

    result = @provider.enroll('http://taller.local:8080/api', 'Mac')

    assert_equal false, result['success']
    assert_includes result['error'], 'rechazó el registro'
  end

  def test_enroll_forwards_display_name_unchanged
    @transport.respond_with('/auth/devices/enroll', 201, 'id' => 'enr-1', 'code' => 'AAAAAA')

    @provider.enroll('http://taller.local:8080/api', 'SketchUp')

    enroll_request = @transport.requests.find { |r| r['path'] == '/auth/devices/enroll' }
    assert_equal 'SketchUp', enroll_request['body']['display_name']
  end

  def test_poll_reports_pending_and_approved
    @transport.respond_with('/auth/devices/enroll/poll', 200, 'status' => 'pending')

    pending = @provider.poll_enrollment('enr-1')
    assert_equal true, pending['success']
    assert_equal 'pending', pending['status']

    @transport.respond_with('/auth/devices/enroll/poll', 200, 'status' => 'approved')
    approved = @provider.poll_enrollment('enr-1')
    assert_equal 'approved', approved['status']
    poll_request = @transport.requests.find { |r| r['path'] == '/auth/devices/enroll/poll' }
    assert_equal 'enr-1', poll_request['body']['id']
  end

  def test_poll_rate_limit_includes_http_status
    @transport.respond_with('/auth/devices/enroll/poll', 429, 'error' => 'too many requests, slow down')

    result = @provider.poll_enrollment('enr-1')
    assert_equal false, result['success']
    assert_equal 429, result['http_status']
    assert_includes result['error'], '429'
  end

  def test_exchange_stores_secret_and_first_token
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => 'token-1')

    result = @provider.exchange_enrollment('enr-1')

    assert_equal true, result['success']
    assert_equal "dev-1:#{'a1' * 32}", @provider.stored_secret
    # The first access token is minted in the same exchange call.
    token_request = @transport.requests.find { |r| r['path'] == '/auth/devices/token' }
    refute_nil token_request
    assert_equal "dev-1:#{'a1' * 32}", token_request['body']['device_secret']
    assert @provider.configured?
    assert_equal 'Bearer token-1', @provider.authorization_header
  end

  def test_exchange_error_does_not_store_anything
    @transport.respond_with('/auth/devices/exchange', 409, 'error' => 'conflict')

    result = @provider.exchange_enrollment('enr-1')

    assert_equal false, result['success']
    assert_nil @provider.stored_secret
    refute @provider.configured?
  end

  def test_authorization_header_raises_without_configuration
    assert_raises(Granete::SketchUpExtension::Auth::NotConfiguredError) do
      @provider.authorization_header
    end
  end

  def test_expired_token_refreshes_from_stored_secret_without_password
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => expired_jwt)
    @provider.exchange_enrollment('enr-1')

    @transport.respond_with('/auth/devices/token', 200, 'access_token' => valid_jwt)

    header = @provider.authorization_header

    assert_equal "Bearer #{valid_jwt}", header
    token_requests = @transport.requests.select { |r| r['path'] == '/auth/devices/token' }
    assert_equal 2, token_requests.length, 'expired access token must re-mint from the device secret'
  end

  def link_with_expired_token!
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => expired_jwt)
    @provider.exchange_enrollment('enr-1')
  end

  # No network and a revoked device are different answers for the designer.
  def test_renewal_without_network_is_a_connection_failure
    link_with_expired_token!
    def @transport.request(*, **) = raise(Granete::SketchUpExtension::Transport::RequestError, 'sin red')

    assert_raises(Granete::SketchUpExtension::Transport::RequestError) { @provider.authorization_header }
  end

  def test_renewal_on_a_failing_server_never_asks_to_link_again
    link_with_expired_token!
    @transport.respond_with('/auth/devices/token', 503)

    assert_raises(Granete::SketchUpExtension::Transport::RequestError) { @provider.authorization_header }
  end

  def test_revoked_device_asks_to_link_again_and_status_survives
    link_with_expired_token!
    @transport.respond_with('/auth/devices/token', 401)

    error = assert_raises(Granete::SketchUpExtension::Auth::NotConfiguredError) { @provider.authorization_header }
    assert_includes error.message, 'volvé a vincularlo'
    assert_nil @provider.status['user']
  end

  # Each read of the OS store starts a process.
  def test_a_live_bearer_never_reads_the_secret_store
    exchange_and_mint
    reads = 0
    @provider.define_singleton_method(:secure_read_secret) { (reads += 1) && super() }

    5.times { assert @provider.configured? && @provider.authorization_header }
    assert_equal 0, reads
    @provider.logout
    refute @provider.configured?
  end

  # #883: the visible identity comes from the live profile endpoint of the
  # exact device session — never from token claims or persisted state.
  def test_status_hydrates_server_confirmed_identity
    exchange_and_mint
    @transport.respond_with('/auth/sketchup/profile', 200,
                            'user' => { 'name' => 'Ana Carpintera', 'email' => 'ana@taller.local' },
                            'organization' => {
                              'id' => 'org-1', 'name' => 'Taller Muebles Sur',
                              'license' => { 'plan' => 'pro', 'status' => 'active' }
                            })

    status = @provider.status

    assert_equal 'logged_in', status['state']
    assert_equal({ 'name' => 'Ana Carpintera', 'email' => 'ana@taller.local' }, status['user'])
    assert_equal({ 'plan' => 'pro', 'status' => 'active' }, status['license'])
    assert_equal({ 'name' => 'Taller Muebles Sur' }, status['organization'])
    profile_request = @transport.requests.find { |r| r['path'] == '/auth/sketchup/profile' }
    refute_nil profile_request, 'status must read the server-confirmed profile'
    assert_equal 'GET', profile_request['method']
    assert_equal "Bearer #{valid_jwt}", profile_request['authorization_header']
    # Nothing identity-shaped is persisted: the session file keeps only
    # non-sensitive connection state.
    on_disk = File.exist?(@store_path) ? File.read(@store_path) : ''
    refute_includes on_disk, 'Ana Carpintera'
    refute_includes on_disk, 'Taller Muebles Sur'
  end

  # #1598: the status carries the server-confirmed capability projection
  # (never roles); an absent block is nil, never an invented permission.
  def test_status_projects_server_confirmed_capabilities
    exchange_and_mint
    @transport.respond_with('/auth/sketchup/profile', 200,
                            'user' => { 'name' => 'Ana Carpintera', 'email' => 'ana@taller.local' },
                            'organization' => {
                              'id' => 'org-1', 'name' => 'Taller Muebles Sur',
                              'license' => { 'plan' => 'pro', 'status' => 'active' }
                            },
                            'capabilities' => { 'can_use_library_dev_mode' => true })

    assert_equal({ 'can_use_library_dev_mode' => true }, @provider.status['capabilities'])

    @transport.respond_with('/auth/sketchup/profile', 200,
                            'user' => { 'name' => 'Ana Carpintera', 'email' => 'ana@taller.local' })

    assert_nil @provider.status['capabilities']
  end

  def test_status_orgless_session_returns_user_without_organization
    exchange_and_mint
    @transport.respond_with('/auth/sketchup/profile', 200,
                            'user' => { 'name' => 'Diseñador Independiente', 'email' => 'solo@free.local' })

    status = @provider.status

    assert_equal 'logged_in', status['state']
    assert_equal({ 'name' => 'Diseñador Independiente', 'email' => 'solo@free.local' }, status['user'])
    assert_nil status['organization']
    assert_nil status['license']
  end

  def test_status_profile_failure_clears_identity_instead_of_showing_stale
    exchange_and_mint
    @transport.respond_with('/auth/sketchup/profile', 200,
                            'user' => { 'name' => 'Ana', 'email' => 'ana@taller.local' },
                            'organization' => { 'name' => 'Taller', 'license' => { 'plan' => 'pro' } })
    assert_equal 'Ana', @provider.status['user']['name']

    @transport.respond_with('/auth/sketchup/profile', 401, 'error' => 'invalid token')

    status = @provider.status

    assert_equal 'logged_in', status['state']
    assert_nil status['user']
    assert_nil status['license']
    assert_nil status['organization']
  end

  def test_status_network_error_degrades_identity_without_raising
    exchange_and_mint
    def @transport.request(command, **_kwargs)
      if command['path'] == '/auth/sketchup/profile'
        raise Granete::SketchUpExtension::Transport::RequestError, 'connection refused'
      end

      { 'status' => 200, 'body' => {} }
    end

    status = @provider.status

    assert_equal 'logged_in', status['state']
    assert_nil status['user']
  end

  def test_status_logged_out_never_reads_profile
    status = @provider.status

    assert_equal 'logged_out', status['state']
    assert_nil status['user']
    assert_nil(@transport.requests.find { |r| r['path'] == '/auth/sketchup/profile' })
  end

  def test_logout_clears_secret_and_access
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => valid_jwt)
    @provider.exchange_enrollment('enr-1')

    @provider.logout

    assert_equal '', @provider.stored_secret
    refute @provider.configured?
    assert_raises(Granete::SketchUpExtension::Auth::NotConfiguredError) do
      @provider.authorization_header
    end
  end

  # #460 SEC-6 review: the access bearer is MEMORY-ONLY — the on-disk
  # session file must never contain it, restart must re-mint from the
  # device secret, and legacy persisted bearers are scrubbed on boot.
  def test_access_token_never_persists_to_disk
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => valid_jwt)
    @provider.exchange_enrollment('enr-1')
    @provider.authorization_header

    on_disk = File.exist?(@store_path) ? File.read(@store_path) : ''
    refute_includes on_disk, 'session_access', 'access bearer must not live in the session file'
    refute_includes on_disk, valid_jwt
  end

  def test_restart_re_mints_access_from_device_secret
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => valid_jwt)
    @provider.exchange_enrollment('enr-1')

    rebooted_transport = FakeTransport.new
    rebooted_transport.base_url = @transport.base_url
    rebooted_transport.respond_with('/auth/devices/token', 200, 'access_token' => valid_jwt)
    rebooted = HermeticProvider.new(
      logger: @logger, transport: rebooted_transport, store_path: @store_path
    )
    rebooted.stored_secret = @provider.stored_secret

    header = rebooted.authorization_header

    assert_equal "Bearer #{valid_jwt}", header
    mints = rebooted_transport.requests.select { |r| r['path'] == '/auth/devices/token' }
    assert_equal 1, mints.length, 'restart must re-mint the access bearer from the secret'
  end

  def test_boot_scrubs_legacy_persisted_access_token
    legacy_dir = File.dirname(@store_path)
    File.write(@store_path, JSON.generate('session_access' => 'legacy-bearer', 'server_url' => 'http://x'))

    scrubbed = HermeticProvider.new(logger: @logger, transport: FakeTransport.new, store_path: @store_path)

    on_disk = File.read(@store_path)
    refute_includes on_disk, 'legacy-bearer'
    assert_equal 'http://x', scrubbed.status['server_url'], 'non-sensitive state must survive the scrub'
    FileUtils.remove_entry(legacy_dir)
  end

  # Fail closed: without a secure OS store the exchange refuses to complete
  # and nothing (memory or disk) keeps the secret. These dispatch tests stub
  # the backend branches, NOT the public secure_* methods: the dispatch and
  # its fail-closed arm are the code under test.
  def test_exchange_fails_closed_without_secure_storage
    unavailable = Class.new(Granete::SketchUpExtension::Auth::DeviceProvider) do
      define_method(:secure_backend) { :unavailable }
    end
    provider = unavailable.new(logger: @logger, transport: @transport, store_path: @store_path)
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")

    result = provider.exchange_enrollment('enr-1')

    assert_equal false, result['success']
    assert_includes result['error'], 'almacenamiento seguro'
    assert provider.send(:secure_read_secret).nil?
    refute provider.configured?
  end

  # Windows: the secret travels through stdin into the Credential Manager
  # vault — never on the powershell command line.
  def test_windows_vault_stores_secret_via_stdin
    captured = []
    windows = Class.new(Granete::SketchUpExtension::Auth::DeviceProvider) do
      define_method(:secure_backend) { :windows_vault }
      define_method(:run_powershell) do |script, stdin: nil|
        captured << { script: script, stdin: stdin }
        ''
      end
    end
    provider = windows.new(logger: @logger, transport: @transport, store_path: @store_path)

    provider.send(:secure_store_secret, 'dev-1:supersecret')

    store_call = captured.first
    assert_includes store_call[:script], 'PasswordVault'
    assert_equal 'dev-1:supersecret', store_call[:stdin]
    # The secret rides stdin; the script (and therefore the powershell argv)
    # is a fixed template that must not embed it.
    refute_includes store_call[:script], 'dev-1:supersecret'
  end

  # #1858 S4: the secret issued by one server never reaches another one.
  def test_enrolling_another_server_never_sends_it_the_previous_credentials
    exchange_and_mint
    @transport.respond_with('/auth/devices/enroll', 201, 'id' => 'enr-2', 'code' => 'ABCD')
    @provider.enroll('http://otro.local', 'SketchUp')
    @transport.requests.clear

    refute @provider.configured?
    assert_raises(Granete::SketchUpExtension::Auth::NotConfiguredError) { @provider.authorization_header }
    refute @provider.refresh_if_needed
    assert_empty @transport.requests

    exchange_and_mint
    assert @provider.configured?
  end

  # A secret stored by an older build has no recorded issuer yet.
  def test_legacy_secret_is_pinned_to_its_server_before_switching
    @provider.stored_secret = 'dev-1:legacy'
    assert @provider.configured?
    @transport.respond_with('/auth/devices/enroll', 201, 'id' => 'enr-2', 'code' => 'ABCD')
    @provider.enroll('http://otro.local', 'SketchUp')
    refute @provider.configured?
  end

  def test_failed_enrollment_keeps_the_working_session
    exchange_and_mint
    @transport.respond_with('/auth/devices/enroll', 503)
    refute @provider.enroll('http://caido.local', 'SketchUp')['success']
    assert_equal 'http://taller.local:8080/api', @transport.base_url
    assert @provider.configured?
    assert_equal "Bearer #{valid_jwt}", @provider.authorization_header
  end

  def test_exchange_reports_a_secret_that_was_not_stored
    @provider.define_singleton_method(:secure_store_secret) { |_secret| nil }
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => 'dev-1:abc')
    result = @provider.exchange_enrollment('enr-1')
    assert_equal false, result['success']
    assert_includes result['error'], 'No se pudo guardar'
  end

  def test_keychain_secret_travels_over_stdin
    inputs = []
    keychain = Class.new(Granete::SketchUpExtension::Auth::DeviceProvider) do
      define_method(:secure_backend) { :keychain }
      define_method(:run_security_commands) { |input| inputs << input }
    end
    provider = keychain.new(logger: @logger, transport: @transport, store_path: @store_path)

    provider.send(:secure_store_secret, 'dev-1:abc_9+/=')
    assert_includes inputs.first, '-w "dev-1:abc_9+/="'
    ['', 'a"b', "a\nb", 'a b', 'a\\b'].each do |unsafe|
      assert_raises(Granete::SketchUpExtension::Auth::SecretStorage::SecureStorageUnavailableError) do
        provider.send(:secure_store_secret, unsafe)
      end
    end
    assert_equal 1, inputs.length
  end

  def test_keychain_backend_dispatches_to_security_cli
    dispatched = []
    keychain = Class.new(Granete::SketchUpExtension::Auth::DeviceProvider) do
      define_method(:secure_backend) { :keychain }
      define_method(:store_mac_keychain) do |secret|
        dispatched << [:store, secret]
      end
      define_method(:read_mac_keychain) do
        dispatched << [:read]
        'stored-secret'
      end
      define_method(:delete_mac_keychain) do
        dispatched << [:delete]
      end
    end
    provider = keychain.new(logger: @logger, transport: @transport, store_path: @store_path)

    provider.send(:secure_store_secret, 'dev-1:xyz')
    assert_equal [:store, 'dev-1:xyz'], dispatched.first
    assert_equal 'stored-secret', provider.send(:secure_read_secret)
    provider.send(:secure_delete_secret)
    assert_includes dispatched, [:delete]
  end

  private

  def exchange_and_mint
    @transport.respond_with('/auth/devices/exchange', 200, 'device_secret' => "dev-1:#{'a1' * 32}")
    @transport.respond_with('/auth/devices/token', 200, 'access_token' => valid_jwt)
    @provider.exchange_enrollment('enr-1')
  end

  # Minimal JWT shapes: only the exp claim matters to the provider.
  def expired_jwt
    payload = Base64.urlsafe_encode64(JSON.generate(exp: Time.now.to_i - 3600)).delete('=')
    ['header', payload, 'sig'].join('.')
  end

  def valid_jwt
    payload = Base64.urlsafe_encode64(JSON.generate(exp: Time.now.to_i + 3600)).delete('=')
    ['header', payload, 'sig'].join('.')
  end
end
