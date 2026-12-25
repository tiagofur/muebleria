# frozen_string_literal: true

require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/transport/adapter'
require_relative '../../src/granete_for_sketchup/connection/transform_contract'

# #1858 S1 — a furniture always equals its own serialized transform.
class TransformContractTest < Minitest::Test
  TC = Granete::SketchUpExtension::Connection::ProjectFurniture::TransformContract
  Vec = Struct.new(:x, :y, :z)
  Host = Struct.new(:origin, :xaxis, :yaxis, :zaxis)

  def host(degrees, origin = [0.0, 0.0, 0.0])
    axes = TC.basis_from_degrees(degrees).map { |axis| Vec.new(*axis) }
    Host.new(Vec.new(*origin), *axes)
  end

  def test_free_rotations_equal_their_own_serialization
    random = Random.new(1858)
    1000.times do
      degrees = Array.new(3) { (random.rand * 360) - 180 }
      placed = host(degrees, Array.new(3) { random.rand * 200 })
      assert TC.equivalent_to_host?(TC.from_host(placed), placed), "giro #{degrees.inspect}"
    end
  end

  def test_rotations_near_vertical_pitch_equal_their_own_serialization
    [90.0, -90.0].product([0.0, 1e-7, 1e-5, 1e-3, 0.1], [0.0, 33.333333]).each do |pitch, delta, yaw|
      placed = host([12.5, pitch - delta, yaw])
      assert TC.equivalent_to_host?(TC.from_host(placed), placed), "pitch #{pitch - delta} yaw #{yaw}"
    end
  end

  def test_a_real_rotation_difference_is_still_detected
    refute TC.equivalent_to_host?(TC.from_host(host([0.0, 0.0, 33.333])), host([0.0, 0.0, 33.334]))
  end
end

# #1858 S6 — the server's own reason reaches the user.
class TransportErrorBodyTest < Minitest::Test
  BODY = Granete::SketchUpExtension::Transport::ErrorBody

  def test_reads_the_server_envelope_and_never_shows_a_text_body
    assert_equal 'El diseño no está activo',
                 BODY.message({ 'body' => { 'code' => 'CONFLICT', 'message' => 'El diseño no está activo' } }, 'x')
    assert_equal 'anidado', BODY.message({ 'body' => { 'error' => { 'message' => 'anidado' } } }, 'x')
    ['<html>502</html>', nil, [], {}, { 'error' => 'texto' }, { 'message' => ' ' }].each do |body|
      assert_equal 'x', BODY.message({ 'body' => body }, 'x')
    end
  end
end
