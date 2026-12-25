# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Transport
      class NotConfiguredError < StandardError; end
      class RequestError < StandardError; end

      # The server's error envelope is { code, message, details }. A proxy may
      # answer with plain text or HTML instead: that is never shown (#1858).
      module ErrorBody
        module_function

        def message(response, fallback)
          body = response['body']
          return fallback unless body.is_a?(Hash)

          text = body['message']
          text = body['error']['message'] if text.nil? && body['error'].is_a?(Hash)
          text.is_a?(String) && !text.strip.empty? ? text : fallback
        end
      end

      class Adapter
        def configured?
          raise NotImplementedError, 'Transport adapters must implement configured?'
        end

        def request(_payload, authorization_header:)
          raise NotImplementedError, 'Transport adapters must implement request'
        end

        # Multipart file upload (#392 / DT-8): payload carries 'path' plus
        # optional 'headers'; the file streams from disk. Adapters that cannot
        # stream raise; there is no fallback to base64 JSON for design
        # artifacts.
        def upload(_payload, _file_path:, _content_type:, _authorization_header: nil)
          raise NotImplementedError, 'Transport adapters must implement upload'
        end
      end

      class NullAdapter < Adapter
        def configured?
          false
        end

        def request(_payload, authorization_header:) # rubocop:disable Lint/UnusedMethodArgument
          raise NotConfiguredError, 'Transport is not configured'
        end

        def upload(payload, file_path:, content_type:, authorization_header: nil) # rubocop:disable Lint/UnusedMethodArgument
          raise NotConfiguredError, 'Transport is not configured'
        end
      end
    end
  end
end
