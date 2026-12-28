# frozen_string_literal: true

require 'json'
# The SketchUp OpenSSL performance cop is disabled inline below: workshop
# connectivity is the product requirement, the only supported host today is
# SketchUp 2026.2 on macOS, and plain-HTTP local servers are unaffected.
require 'digest'
require 'net/http' # rubocop:disable SketchupPerformance/OpenSSL
require 'uri'

module Granete
  module SketchUpExtension
    module Transport
      # Minimal JSON-over-HTTPS adapter for the Granete API. Implements the
      # Transport::Adapter port: request payloads are
      # { 'method' => 'GET'|'POST', 'path' => '/api/...', 'body' => <hash|nil> }
      # and responses are { 'status' => <integer>, 'body' => <parsed JSON> }.
      # Certificate verification stays ON; redirects are not followed.
      class HttpAdapter < Adapter
        DEFAULT_TIMEOUT_SECONDS = 15
        # Idle time an open connection is reused for. Well below the server's
        # own idle limit; past it Net::HTTP reconnects before sending.
        KEEP_ALIVE_SECONDS = 10

        attr_reader :base_url

        # #1599: header announcing the library developer mode to the server.
        LIBRARY_MODE_HEADER = 'X-Granete-Library-Mode'

        # #1599: callable returning 'draft' while the library developer mode
        # is ON (nil otherwise). Every request then carries the header, so the
        # server can mark the projects it creates or syncs; it decides whether
        # the caller may (only roles allowed to use the mode, #1598).
        attr_writer :library_mode_provider

        def initialize(base_url: nil, logger: nil, timeout_seconds: DEFAULT_TIMEOUT_SECONDS)
          super()
          @base_url = normalize_base_url(base_url)
          @logger = logger
          @timeout_seconds = timeout_seconds
        end

        def configured?
          !@base_url.nil?
        end

        def base_url=(value)
          @base_url = normalize_base_url(value)
        end

        def request(payload, authorization_header: nil)
          raise NotConfiguredError, 'Transport is not configured' unless configured?

          uri = build_uri(payload.fetch('path'))
          http = session_for(uri)
          request = build_request(uri, payload, authorization_header)

          response = perform(http, request)
          {
            'status' => response.code.to_i,
            'headers' => response.each_header.to_h,
            'body' => parse_body(response)
          }
        rescue NotConfiguredError
          raise
        rescue StandardError => e
          close_session
          @logger&.error('transport_request_failed', error: e)
          raise RequestError, "No se pudo conectar con el servidor de Granete: #{e.message}"
        end

        # #1102 Slice D: raw variant for the library release contract — the
        # manifest must reach LibraryStore as the EXACT server bytes (the
        # synchronizer JSON-parses it itself) and blob bodies are verified
        # against their sha256 before anything re-serializes them. Never use
        # this for payloads the caller wants as parsed JSON.
        def request_raw(payload, authorization_header: nil)
          raise NotConfiguredError, 'Transport is not configured' unless configured?

          uri = build_uri(payload.fetch('path'))
          http = session_for(uri)
          request = build_request(uri, payload, authorization_header)

          response = perform(http, request)
          { 'status' => response.code.to_i, 'body' => response.body.to_s }
        rescue NotConfiguredError
          raise
        rescue StandardError => e
          close_session
          @logger&.error('transport_request_raw_failed', error: e)
          raise RequestError, "No se pudo conectar con el servidor de Granete: #{e.message}"
        end

        # Multipart file upload (#392 / DT-8). The artifact streams from disk
        # through MultipartBody — never a base64 JSON body — so publishing a
        # large .skp stays memory-flat.
        # rubocop:disable-next Metrics/AbcSize
        def upload(payload, file_path:, content_type:, authorization_header: nil)
          raise NotConfiguredError, 'Transport is not configured' unless configured?

          uri = build_uri(payload.fetch('path'))
          http = build_http(uri)
          # Model uploads dwarf the JSON timeout budget; give the write side
          # its own generous bound instead of blocking the dialog thread.
          http.write_timeout = @timeout_seconds * 8
          http.read_timeout = @timeout_seconds * 8

          boundary = "granete-#{Digest::SHA256.hexdigest("#{Time.now.to_f}-#{rand}")[0, 32]}"
          File.open(file_path, 'rb') do |file|
            body = MultipartBody.new(boundary: boundary, field: 'file',
                                     filename: File.basename(file_path),
                                     content_type: content_type, file: file)
            request = Net::HTTP::Post.new(uri.request_uri)
            request['Accept'] = 'application/json'
            request['Content-Type'] = "multipart/form-data; boundary=#{boundary}"
            request['Content-Length'] = body.content_length.to_s
            request['Authorization'] = authorization_header if authorization_header
            if payload['headers'].is_a?(Hash)
              payload['headers'].each do |k, v|
                request[k.to_s] = v.to_s
              end
            end
            # Net::HTTP treats #body as a String and calls #bytesize on it.
            # MultipartBody is an IO-like reader, so it must be assigned as a
            # stream or the upload fails locally before a single byte is sent.
            request.body_stream = body

            response = perform(http, request)
            {
              'status' => response.code.to_i,
              'headers' => response.each_header.to_h,
              'body' => parse_body(response)
            }
          end
        rescue NotConfiguredError
          raise
        rescue StandardError => e
          @logger&.error('transport_upload_failed', error: e)
          raise RequestError, "No se pudo subir el archivo a Granete: #{e.message}"
        ensure
          http.finish if http&.started?
        end

        LOCAL_HOSTS = %w[localhost 127.0.0.1 ::1].freeze

        private

        def local_host?(host)
          return false if host.nil?

          h = host.downcase
          LOCAL_HOSTS.include?(h) || h.end_with?('.local', '.internal', '.localhost')
        end

        def normalize_base_url(value)
          return nil if value.nil? || value.strip.empty?

          trimmed = value.strip
          trimmed = "https://#{trimmed}" unless trimmed.start_with?('http://', 'https://')
          trimmed = "#{trimmed}/api" unless trimmed.end_with?('/api')
          uri = URI.parse(trimmed)
          return nil unless uri.is_a?(URI::HTTP) && !uri.host.nil?

          # Enforce HTTPS on remote/internet endpoints to protect credentials in transit.
          if uri.scheme == 'http' && !local_host?(uri.host)
            uri.scheme = 'https'
            trimmed = uri.to_s
          end

          trimmed.sub(%r{/\z}, '')
        rescue URI::InvalidURIError
          nil
        end

        def build_uri(path)
          joined = path.start_with?('/') ? path : "/#{path}"
          URI.parse("#{@base_url}#{joined}")
        end

        # One connection serves the requests of a gesture (catalog, resolve,
        # register): a new one costs a TLS handshake each time.
        def session_for(uri)
          key = [uri.scheme, uri.host, uri.port]
          return @session if @session && @session_key == key

          close_session
          @session_key = key
          @session = build_http(uri)
          @session.keep_alive_timeout = KEEP_ALIVE_SECONDS
          @session
        end

        def close_session
          session = @session
          @session = @session_key = nil
          session.finish if session&.started?
        rescue IOError
          nil
        end

        def build_http(uri)
          http = Net::HTTP.new(uri.host, uri.port)
          http.use_ssl = uri.is_a?(URI::HTTPS)
          http.open_timeout = @timeout_seconds
          http.read_timeout = @timeout_seconds
          http
        end

        def build_request(uri, payload, authorization_header)
          method = (payload['method'] || 'GET').upcase
          request = Net::HTTP.const_get(method.capitalize).new(uri.request_uri)
          request['Accept'] = 'application/json'
          request['Authorization'] = authorization_header if authorization_header
          request[LIBRARY_MODE_HEADER] = 'draft' if library_draft_mode?
          if payload['headers'].is_a?(Hash)
            payload['headers'].each do |k, v|
              request[k.to_s] = v.to_s
            end
          end
          if payload['body']
            request['Content-Type'] = 'application/json'
            request.body = JSON.generate(payload['body'])
          end
          request
        end

        def library_draft_mode?
          return false unless @library_mode_provider

          @library_mode_provider.call == 'draft'
        rescue StandardError => e
          @logger&.warn('library_mode_provider_failed', error: e)
          false
        end

        def perform(http, request)
          http.start unless http.started?
          http.request(request)
        end

        def parse_body(response)
          raw = response.body.to_s
          return '' if raw.empty?

          JSON.parse(raw)
        rescue JSON::ParserError
          raw
        end
      end
    end
  end
end
