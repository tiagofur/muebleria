# frozen_string_literal: true

require 'socket'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/transport/adapter'
require_relative '../../src/granete_for_sketchup/transport/http_adapter'

# The requests of one gesture share a connection against a real local socket.
class HttpAdapterSessionTest < Minitest::Test
  def setup
    @accepted = 0
    @server = TCPServer.new('127.0.0.1', 0)
    @drop_after_reply = false
    @thread = Thread.new { serve }
    @adapter = Granete::SketchUpExtension::Transport::HttpAdapter.new(
      base_url: "http://127.0.0.1:#{@server.addr[1]}"
    )
  end

  def teardown
    @thread.kill
    @server.close
  end

  def test_consecutive_requests_reuse_the_connection
    3.times { assert_equal 200, get['status'] }
    assert_equal 200, @adapter.request({ 'method' => 'POST', 'path' => '/x', 'body' => { 'a' => 1 } })['status']
    assert_equal({ 'status' => 200, 'body' => '{"ok":true}' },
                 @adapter.request_raw({ 'method' => 'GET', 'path' => '/x' }))

    assert_equal 1, @accepted
  end

  def test_a_closed_connection_is_replaced
    @drop_after_reply = true
    2.times { assert_equal 200, get['status'] }

    assert_equal 2, @accepted
  end

  def test_a_failure_does_not_poison_the_next_request
    @adapter.define_singleton_method(:perform) { |_http, _request| raise Errno::ECONNRESET }
    assert_raises(Granete::SketchUpExtension::Transport::RequestError) { get }

    @adapter.singleton_class.send(:remove_method, :perform)
    assert_equal 200, get['status']
  end

  private

  def get
    @adapter.request({ 'method' => 'GET', 'path' => '/x' })
  end

  def serve
    loop do
      socket = @server.accept
      @accepted += 1
      Thread.new { answer(socket) }
    end
  end

  def answer(socket)
    while (line = socket.gets)
      length = 0
      while (line = socket.gets.to_s.chomp) && !line.empty?
        length = line.split(':').last.to_i if line.downcase.start_with?('content-length')
      end
      socket.read(length) if length.positive?
      closing = @drop_after_reply ? "Connection: close\r\n" : ''
      socket.write("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n#{closing}\r\n{\"ok\":true}")
      break if @drop_after_reply
    end
    socket.close
  rescue IOError, Errno::ECONNRESET
    nil
  end
end
