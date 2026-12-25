# frozen_string_literal: true

require 'json'
require 'base64'
require 'digest'
require 'fileutils'
require 'time'

module Granete
  module SketchUpExtension
    module Auth
      # Secure device-secret storage (#460 SEC-6). The device secret is the
      # ONLY persisted credential: it lives in the OS credential store
      # (macOS Keychain, Windows Credential Manager vault). There is NO
      # plaintext file fallback — on any other platform the provider fails
      # closed and enrollment is refused there.
      module SecretStorage
        SECRET_KEY = 'granete_sketchup_device_secret'
        SERVICE_NAME = 'granete_sketchup'
        # Printable ASCII without space, double quote or backslash.
        KEYCHAIN_SAFE_SECRET = /\A[!#-\[\]-~]+\z/

        # Raised when the platform has no secure store. Callers must fail
        # closed: never downgrade the secret to a plain file.
        class SecureStorageUnavailableError < StandardError; end

        def secure_store_secret(secret)
          case secure_backend
          when :keychain then store_mac_keychain(secret)
          when :windows_vault then store_windows_vault(secret)
          else
            raise SecureStorageUnavailableError,
                  'No hay almacenamiento seguro disponible en este sistema.'
          end
        end

        def secure_read_secret
          case secure_backend
          when :keychain then read_mac_keychain
          when :windows_vault then read_windows_vault
          end
        end

        def secure_delete_secret
          case secure_backend
          when :keychain then delete_mac_keychain
          when :windows_vault then delete_windows_vault
          end
        end

        private

        def secure_backend
          if RUBY_PLATFORM.include?('darwin')
            :keychain
          elsif RUBY_PLATFORM.match?(/mswin|mingw|cygwin|win/)
            :windows_vault
          else
            :unavailable
          end
        end

        # #1858: the secret travels over stdin (`security -i`), never on the
        # command line, where process listings would expose it. The value
        # comes from a server and is quoted into that command, so anything
        # that could end the quoting is refused.
        def store_mac_keychain(secret)
          unless secret.to_s.match?(KEYCHAIN_SAFE_SECRET)
            raise SecureStorageUnavailableError, 'El servidor entregó una credencial con formato inválido.'
          end

          run_security_commands(
            %(add-generic-password -U -s "#{SECRET_KEY}" -a "#{SERVICE_NAME}" -w "#{secret}"\n)
          )
          nil
        end

        def run_security_commands(input)
          IO.popen(%w[security -i], 'r+', err: File::NULL) do |io|
            io.write(input)
            io.close_write
            io.read
          end
        end

        def read_mac_keychain
          out = `security find-generic-password -s "#{SECRET_KEY}" -a "#{SERVICE_NAME}" -w 2>/dev/null`
          out.strip
        end

        def delete_mac_keychain
          `security delete-generic-password -s "#{SECRET_KEY}" -a "#{SERVICE_NAME}" 2>/dev/null`
          nil
        end
      end

      # Windows Credential Manager vault adapter (WinRT PasswordVault via
      # Windows PowerShell). The secret travels over stdin — never on the
      # powershell command line, where process listings would expose it.
      module WindowsVaultStorage
        VAULT_RESOURCE = 'granete_sketchup'
        VAULT_USER = 'granete_sketchup'

        private

        def store_windows_vault(secret)
          run_powershell(windows_vault_store_script, stdin: secret)
          nil
        end

        def read_windows_vault
          run_powershell(windows_vault_read_script).to_s.strip
        end

        def delete_windows_vault
          run_powershell(windows_vault_delete_script)
          nil
        end

        def windows_vault_store_script
          <<~POWERSHELL
            [Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
            $vault = New-Object Windows.Security.Credentials.PasswordVault
            $secret = [Console]::In.ReadToEnd()
            $credential = New-Object Windows.Security.Credentials.PasswordCredential('#{VAULT_RESOURCE}', '#{VAULT_USER}', $secret)
            $vault.Add($credential)
          POWERSHELL
        end

        def windows_vault_read_script
          <<~POWERSHELL
            [Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
            $vault = New-Object Windows.Security.Credentials.PasswordVault
            try {
              $credential = $vault.Retrieve('#{VAULT_RESOURCE}', '#{VAULT_USER}')
              Write-Output $credential.Password
            } catch {
              Write-Output ''
            }
          POWERSHELL
        end

        def windows_vault_delete_script
          <<~POWERSHELL
            [Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
            $vault = New-Object Windows.Security.Credentials.PasswordVault
            try {
              $credential = $vault.Retrieve('#{VAULT_RESOURCE}', '#{VAULT_USER}')
              $vault.Remove($credential)
            } catch {
            }
          POWERSHELL
        end

        def run_powershell(script, stdin: nil)
          IO.popen(['powershell', '-NoProfile', '-NonInteractive', '-Command', script], 'w+') do |io|
            io.write(stdin) if stdin
            io.close_write
            io.read
          end
        end
      end

      # File-backed session store for non-sensitive data (server URL, cached
      # state label). The access bearer is deliberately NOT part of this
      # store: it lives only in memory and is re-minted from the device
      # secret on every SketchUp start.
      module SessionStore
        private

        def default_store_path
          support = File.join(Dir.home, 'Library', 'Application Support', 'Granete')
          File.join(support, 'sketchup_extension_session.json')
        end

        def load_store
          return {} unless File.exist?(@store_path)

          parsed = JSON.parse(File.read(@store_path))
          parsed.is_a?(Hash) ? parsed : {}
        rescue Errno::EACCES, Errno::ENOENT, JSON::ParserError => e
          @logger&.error('session_store_unreadable', error: e)
          {}
        end

        def read_value(key, default)
          value = @store[key]
          value.nil? ? default : value
        end

        def write_value(key, value)
          @store[key] = value
          persist_store
        end

        def delete_value(key)
          @store.delete(key)
          persist_store
        end

        def persist_store
          dirname = File.dirname(@store_path)
          FileUtils.mkdir_p(dirname, mode: 0o700)
          tmp_path = "#{@store_path}.tmp.#{Process.pid}.#{rand(10_000)}"
          File.open(tmp_path, 'w', 0o600) { |f| f.write(JSON.generate(@store)) }
          File.chmod(0o600, tmp_path)
          File.rename(tmp_path, @store_path)
          true
        rescue SystemCallError, IOError => e
          FileUtils.rm_f(tmp_path) if tmp_path && File.exist?(tmp_path)
          @logger&.error('session_store_write_failed', error: e)
          false
        end
      end

      # #1858 — which server the stored device secret belongs to, so it is
      # never sent to another one.
      module SecretCustody
        # #1858: the server that issued the stored device secret. The secret
        # is only ever sent there. Absent = written by an older build, whose
        # secret belongs to the configured server; empty = no usable secret.
        KEY_SECRET_SERVER = 'device_secret_server'

        private

        # Points the transport at the server being enrolled. Success adopts it
        # and drops the previous server's bearer; anything else returns to the
        # session that was already working.
        def on_candidate_server(server_url)
          previous_url = @transport.base_url
          adopted = false
          pin_secret_to(previous_url)
          @transport.base_url = server_url
          result = yield @transport
          if result['success']
            adopted = true
            @access_token = nil unless @transport.base_url == previous_url
            write_value(DeviceProvider::KEY_SERVER_URL, @transport.base_url.to_s)
          end
          result
        ensure
          @transport.base_url = previous_url unless adopted
        end

        def pin_secret_to(server_url)
          write_value(KEY_SECRET_SERVER, server_url.to_s) if server_url && @store[KEY_SECRET_SERVER].nil?
        end

        def secret_issued_by_current_server?
          issuer = @store[KEY_SECRET_SERVER]
          issuer.nil? || issuer == @transport.base_url.to_s
        end

        # The OS tools do not report a failed write reliably, so the stored
        # value is read back. The issuer is emptied first: an interruption can
        # never pair this secret with the previous server.
        def store_device_secret(secret)
          if secret.empty?
            raise SecretStorage::SecureStorageUnavailableError, 'El servidor no entregó la credencial del dispositivo.'
          end

          write_value(KEY_SECRET_SERVER, '')
          secure_store_secret(secret)
          unless secure_read_secret == secret
            raise SecretStorage::SecureStorageUnavailableError,
                  'No se pudo guardar la credencial en el almacenamiento seguro del sistema.'
          end

          write_value(KEY_SECRET_SERVER, @transport.base_url.to_s)
        end
      end

      # Exchanges the device secret for the short-lived bearer.
      module AccessRenewal
        SESSION_MISSING = 'SketchUp no está vinculado a Granete; iniciá sesión.'
        SESSION_REFUSED = 'La sesión de SketchUp ya no es válida; volvé a vincularlo desde Cuenta.'
        REFUSED_STATUSES = [400, 401, 403, 404, 410].freeze

        def refresh_if_needed
          return false unless configured?
          return false if !access_token_expired? && seconds_until_expiry > DeviceProvider::REFRESH_MARGIN_SECONDS

          secret = secure_read_secret
          return false if secret.nil? || secret.empty?

          fetch_token(secret)['success']
        rescue Transport::RequestError, NotConfiguredError, JSON::ParserError => e
          @logger&.error('session_refresh_failed', error: e)
          false
        end

        private

        # A request needs a bearer NOW. Why there is none matters: without a
        # network the caller reports «no connection» (Transport::RequestError),
        # and only a refusal asks to link SketchUp again.
        def renew_access!
          raise NotConfiguredError, SESSION_MISSING unless configured?

          @access_token = nil
          result = fetch_token(secure_read_secret)
          return if result['success'] && !@access_token.to_s.empty?
          raise NotConfiguredError, SESSION_REFUSED if REFUSED_STATUSES.include?(result['http_status'])

          raise Transport::RequestError, 'El servidor de Granete no pudo renovar la sesión; probá de nuevo.'
        end

        def fetch_token(device_secret)
          response = @transport.request(
            { 'method' => 'POST', 'path' => '/auth/devices/token',
              'body' => { 'device_secret' => device_secret } }
          )
          if response['status'] == 200
            body = response['body'].is_a?(Hash) ? response['body'] : {}
            @access_token = body['access_token'].to_s
            { 'success' => true }
          else
            { 'success' => false, 'http_status' => response['status'],
              'error' => "Error de autenticación (#{response['status']})." }
          end
        end
      end

      # DeviceProvider implements the Auth::Provider interface using the SEC-6
      # device credential flow. It stores a revocable device secret securely
      # and exchanges it for short-lived access tokens.
      class DeviceProvider < Provider
        include SecretStorage
        include WindowsVaultStorage
        include SessionStore
        include SecretCustody
        include AccessRenewal

        AUTH_TRANSPORT = 'sketchup'
        KEY_SERVER_URL = 'server_url'
        KEY_SESSION_STATE = 'session_state'
        # Pre-review builds persisted the access bearer in the session file;
        # boot scrubs it so the on-disk contract holds everywhere.
        LEGACY_KEY_SESSION_ACCESS = 'session_access'

        # The backend issues 15-minute bearers; re-mint only near expiry so a
        # normal request never pays a token round-trip.
        REFRESH_MARGIN_SECONDS = 2 * 60

        attr_reader :transport, :store_path

        def initialize(logger:, transport: nil, store_path: nil)
          super()
          @logger = logger
          @store_path = store_path || default_store_path
          @store = load_store
          # #460 SEC-6 review: the access bearer is MEMORY-ONLY. Restarting
          # SketchUp re-mints it from the device secret.
          @access_token = nil
          delete_value(LEGACY_KEY_SESSION_ACCESS) if @store.key?(LEGACY_KEY_SESSION_ACCESS)
          @transport = transport || Transport::HttpAdapter.new(base_url: stored_server_url, logger: logger)
        end

        # Initiates the enrollment flow. Returns { id, code, expires_at }
        def enroll(server_url, display_name)
          on_candidate_server(server_url) do |adapter|
            response = adapter.request(
              { 'method' => 'POST', 'path' => '/auth/devices/enroll',
                'body' => { 'client_type' => 'sketchup', 'display_name' => display_name } }
            )
            if response['status'] == 201
              body = response['body'].is_a?(Hash) ? response['body'] : {}
              { 'success' => true, 'id' => body['id'], 'code' => body['code'], 'expires_at' => body['expires_at'] }
            else
              { 'success' => false, 'error' => "El servidor rechazó el registro (#{response['status']})." }
            end
          end
        rescue Transport::RequestError, Transport::NotConfiguredError => e
          { 'success' => false, 'error' => e.message }
        end

        # Polls the enrollment status.
        def poll_enrollment(enrollment_id)
          response = @transport.request(
            { 'method' => 'POST', 'path' => '/auth/devices/enroll/poll',
              'body' => { 'id' => enrollment_id } }
          )
          body = response['body'].is_a?(Hash) ? response['body'] : {}
          if response['status'] == 200
            { 'success' => true, 'status' => body['status'] }
          else
            {
              'success' => false,
              'http_status' => response['status'],
              'error' => "Error al consultar estado (#{response['status']})."
            }
          end
        rescue Transport::RequestError, Transport::NotConfiguredError => e
          { 'success' => false, 'error' => e.message }
        end

        # Exchanges the approved enrollment for a device secret and token.
        def exchange_enrollment(enrollment_id)
          response = @transport.request(
            { 'method' => 'POST', 'path' => '/auth/devices/exchange',
              'body' => { 'enrollment_id' => enrollment_id } }
          )
          if response['status'] == 200
            body = response['body'].is_a?(Hash) ? response['body'] : {}
            begin
              store_device_secret(body['device_secret'].to_s)
            rescue SecureStorageUnavailableError => e
              # Fail closed: never keep the secret in memory-only or plain
              # storage when the OS has no secure store.
              return { 'success' => false, 'error' => e.message }
            end
            fetch_token(body['device_secret'])
          else
            { 'success' => false, 'error' => "Error al intercambiar credencial (#{response['status']})." }
          end
        rescue Transport::RequestError, Transport::NotConfiguredError => e
          { 'success' => false, 'error' => e.message }
        end

        def logout
          @access_token = nil
          write_value(KEY_SESSION_STATE, '')
          secure_delete_secret
          delete_value(KEY_SECRET_SERVER)
          @transport.base_url = nil
          nil
        end

        def configured?
          return false unless secret_issued_by_current_server? && @transport.configured?
          # Reading the OS store starts a process (a PowerShell on Windows) and
          # every request asks: a live bearer already proves the credential.
          return true unless access_token_expired?

          !secure_read_secret.to_s.empty?
        end

        def authorization_header
          access = @access_token.to_s
          if access.empty? || access_token_expired?
            renew_access!
            access = @access_token.to_s
          end

          "Bearer #{access}"
        end

        # #883: the visible account identity is ALWAYS the server-confirmed
        # profile of the exact device session. The endpoint is read live on
        # each status update — token claims are never surfaced as a visible
        # identity, nothing identity-shaped is persisted, and any failure
        # (network, revoked device, expired/changed membership) yields nil
        # so the panel degrades to its unknown state instead of showing a
        # stale identity. Org-less sessions (selection phase) get their user
        # block with no organization.
        def status
          profile = fetch_current_profile if configured?
          organization = profile && profile['organization']
          {
            'state' => configured? ? 'logged_in' : 'logged_out',
            'server_url' => stored_server_url.to_s,
            'user' => profile && profile['user'],
            'license' => profile && organization && organization['license'],
            'organization' => organization && { 'name' => organization['name'] },
            # #1598: server-confirmed capability projection (never roles).
            'capabilities' => profile && profile['capabilities']
          }
        end

        # Explicit identity projection: session (sid, auth_started_at),
        # user, organization + membership, authorization epochs and the
        # transport boundary. Everything a technical renewal preserves and
        # a logout / re-enrollment / org change / session change alters.
        CONTEXT_IDENTITY_CLAIMS = %w[
          sub user_id email role roles org_id membership_id
          membership_credential_version organization_credential_version
          auth_started_at sid typ transport client ver aud iss
          platform_admin support
        ].freeze

        # Non-secret session-context identity with explicit semantics
        # (#469 gesture guard): a one-way digest of the token's projected
        # identity claims plus the server endpoint. A technical refresh
        # (new jti/nbf/exp/iat, same session) keeps the id so a live
        # placement gesture survives; a new session, organization,
        # membership or authorization epoch changes it; logout or a
        # backend switch voids or changes it. The context is UNUSABLE
        # (nil) when the token is still expired after an attempted
        # refresh, the payload is empty, or the essential identity fields
        # are missing — a decodable payload alone is not a valid identity.
        # Callers fail closed; nil never equals nil. The bearer itself is
        # never compared or exposed.
        def session_context_id
          return nil unless configured?

          refresh_if_needed if @access_token.to_s.empty? || access_token_expired?
          return nil if access_token_expired?

          payload = decode_session_payload
          return nil unless payload.is_a?(Hash) && !payload.empty?

          identity = CONTEXT_IDENTITY_CLAIMS.to_h { |key| [key, payload[key]] }
          return nil unless context_identity_complete?(identity)

          Digest::SHA256.hexdigest("#{stored_server_url}|#{identity.sort_by { |k, _| k }.inspect}")
        rescue StandardError => e
          @logger&.error('session_context_id_failed', error: e)
          nil
        end

        def current_organization_id
          return nil unless configured?

          refresh_if_needed if @access_token.to_s.empty? || access_token_expired?
          return nil if access_token_expired?

          payload = decode_session_payload
          payload && payload['org_id']
        end

        private

        # Server-confirmed identity read for #883. Failures return nil —
        # they must clear the display, never fall back to a cached or
        # inferred identity.
        def fetch_current_profile
          response = @transport.request(
            { 'method' => 'GET', 'path' => '/auth/sketchup/profile' },
            authorization_header: authorization_header
          )
          body = response['body']
          response['status'] == 200 && body.is_a?(Hash) ? body : nil
        rescue Transport::RequestError, Transport::NotConfiguredError, NotConfiguredError => e
          @logger&.error('session_profile_failed', error: e)
          nil
        end

        def seconds_until_expiry
          payload = decode_session_payload
          exp = payload && payload['exp']
          return nil unless exp.is_a?(Numeric)

          exp - Time.now.to_i
        end

        def access_token_expired?
          sec = seconds_until_expiry
          sec.nil? || sec <= 0
        end

        # Essential identity fields: the user (sub or user_id — the Go
        # issuer writes both with the same value) and the transport
        # boundary (transport, typ or client). Without them a decodable
        # payload is NOT a usable context identity.
        def context_identity_complete?(identity)
          user = identity['sub'].to_s
          user = identity['user_id'].to_s if user.empty?
          return false if user.empty?

          boundary = [identity['transport'], identity['typ'], identity['client']]
                     .compact.map(&:to_s).reject(&:empty?)
          !boundary.empty?
        end

        def decode_session_payload
          access = @access_token.to_s
          return nil if access.empty?

          segments = access.split('.')
          return nil unless segments.length == 3

          padded = Base64.urlsafe_decode64(segments[1].ljust((segments[1].length + 3) & ~3, '='))
          JSON.parse(padded)
        rescue ArgumentError, JSON::ParserError
          nil
        end

        def stored_server_url
          url = read_value(KEY_SERVER_URL, '').to_s
          url.empty? ? nil : url
        end
      end
    end
  end
end
