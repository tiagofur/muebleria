# frozen_string_literal: true

require 'tmpdir'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/assets/asset_resolver'
require_relative '../../src/granete_for_sketchup/assets/hardware_asset_cache'
require_relative '../../src/granete_for_sketchup/assets/hardware_asset_grant_manager'
require_relative '../../src/granete_for_sketchup/assets/hardware_asset_downloader'
require_relative '../../src/granete_for_sketchup/assets/asset_loader'
require_relative '../../src/granete_for_sketchup/library/catalog_provider'
require_relative '../../src/granete_for_sketchup/library/layout_contract'

class AssetLoaderTest < Minitest::Test
  class FakeDownloader
    attr_reader :download_calls

    def initialize(canned_path = nil)
      @canned_path = canned_path
      @download_calls = []
    end

    def download_asset(asset_id:, revision_id:, sha256: nil, expected_bytes: nil, org_id: nil)
      @download_calls << {
        asset_id: asset_id, revision_id: revision_id, sha256: sha256,
        expected_bytes: expected_bytes, org_id: org_id
      }
      @canned_path
    end
  end

  def setup
    SketchupStub.reset!
    @model = Sketchup.active_model
    @target_group = @model.active_entities.add_group
    @tmp_dir = Dir.mktmpdir('asset_loader_test')
    @cache = Granete::SketchUpExtension::Assets::HardwareAssetCache.new(cache_dir: @tmp_dir)
  end

  def teardown
    FileUtils.remove_entry(@tmp_dir) if @tmp_dir && File.directory?(@tmp_dir)
  end

  def test_copies_of_a_hardware_open_its_file_once
    path = File.join(@tmp_dir, 'hinge.skp')
    File.binwrite(path, 'SKP')
    loads = 0
    definitions = @model.definitions
    original = definitions.method(:load)
    definitions.define_singleton_method(:load) { |file| (loads += 1) && original.call(file) }
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(downloader: FakeDownloader.new(path))
    copy = lambda do
      loader.load_asset_instance(@model, 'hinge', @target_group.definition, [0, 0, 0], revision_id: 'rev-1')
    end

    assert_equal 1, Array.new(3) { copy.call.definition }.uniq.length
    assert_equal 1, loads

    loader.clear_diagnostics
    copy.call
    assert_equal 2, loads
  end

  def test_asset_resolver_returns_nil_for_missing_asset
    resolver = Granete::SketchUpExtension::Assets::AssetResolver.new
    assert_nil resolver.resolve_skp_path('non_existent_asset_xyz')
  end

  def test_asset_loader_returns_nil_for_unresolvable_asset
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new
    result = loader.load_asset_instance(@model, 'missing_asset', @target_group)
    refute result
  end

  def test_prefetch_calls_downloader_and_caches_asset
    dummy_file = File.join(@tmp_dir, 'sample.skp')
    File.binwrite(dummy_file, 'SKP DATA')

    downloader = FakeDownloader.new(dummy_file)
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: downloader,
      cache: @cache
    )

    placement = Granete::SketchUpExtension::Library::LayoutHardwarePlacement.new(
      placement_id: 'hw-1',
      asset_id: 'ast-handle',
      asset_revision_id: 'rev-handle-1',
      sha256: 'sha256-abc123',
      expected_bytes: 8
    )

    loader.prefetch_hardware_assets([placement])

    assert_equal 1, downloader.download_calls.length
    call = downloader.download_calls.first
    assert_equal 'ast-handle', call[:asset_id]
    assert_equal 'rev-handle-1', call[:revision_id]
    assert_empty loader.diagnostics
  end

  def test_prefetch_records_diagnostic_when_download_fails
    downloader = FakeDownloader.new(nil)
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: downloader,
      cache: @cache
    )

    placement = Granete::SketchUpExtension::Library::LayoutHardwarePlacement.new(
      placement_id: 'hw-err',
      hardware_id: 'hw-pull',
      asset_id: 'ast-missing',
      asset_revision_id: 'rev-missing-1'
    )

    loader.prefetch_hardware_assets([placement])

    assert_equal 1, loader.diagnostics.length
    diag = loader.diagnostics.first
    assert_equal 'hardware_asset_missing', diag['code']
    assert_equal 'ast-missing', diag['assetId']
    assert_equal 'rev-missing-1', diag['assetRevisionId']
  end

  def test_load_asset_instance_with_basis_mounts_with_axes_transform
    dummy_file = File.join(@tmp_dir, 'handle_rigid.skp')
    File.binwrite(dummy_file, 'SKP DATA')

    downloader = FakeDownloader.new(dummy_file)
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: downloader,
      cache: @cache
    )

    basis = {
      'x' => [1.0, 0.0, 0.0],
      'y' => [0.0, 0.0, 1.0],
      'z' => [0.0, -1.0, 0.0]
    }
    pos_mm = [254.0, 508.0, 762.0] # 10, 20, 30 inches

    instance = loader.load_asset_instance(
      @model, 'ast-handle', @target_group, pos_mm,
      basis: basis,
      revision_id: 'rev-handle-1'
    )

    refute_nil instance
    # In sketchup stub, transformation origin is in inches
    transform = instance.transformation
    assert_in_delta 10.0, transform.origin.x, 0.001
    assert_in_delta 20.0, transform.origin.y, 0.001
    assert_in_delta 30.0, transform.origin.z, 0.001

    # Check axes
    assert_equal [1.0, 0.0, 0.0], transform.xaxis.to_a
    assert_equal [0.0, 0.0, 1.0], transform.yaxis.to_a
    assert_equal [0.0, -1.0, 0.0], transform.zaxis.to_a
  end

  def test_loader_does_not_bypass_downloader_via_cache_get
    # Seed cache directly
    dummy_sha = Digest::SHA256.hexdigest('SKP DATA')
    @cache.put(
      asset_id: 'ast-direct',
      revision_id: 'rev-1',
      data: 'SKP DATA',
      sha256: dummy_sha,
      expected_bytes: 8,
      org_id: 'org-test'
    )

    # Downloader returns nil (e.g. unauthenticated or revoked session)
    downloader = FakeDownloader.new(nil)
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: downloader,
      cache: @cache
    )

    # Even though file is in @cache, loader must NOT return it
    result = loader.load_asset_instance(
      @model, 'ast-direct', @target_group, [0, 0, 0],
      revision_id: 'rev-1', sha256: dummy_sha,
      expected_bytes: 8, org_id: 'org-test'
    )
    assert_nil result
  end

  def test_mount_frame_contract_does_not_modify_existing_skp_placement_pose
    # Increment A contract guarantees: introducing mountFrame / assetNormalization
    # does NOT prematurely alter how existing SKP hardware assets are placed in SketchUp.
    # Placement transform must remain purely based on placement.translation and placement.basis
    # until visual preparation consumption is explicitly wired in subsequent increments.
    dummy_file = File.join(@tmp_dir, 'handle_legacy.skp')
    File.binwrite(dummy_file, 'SKP LEGACY')

    downloader = FakeDownloader.new(dummy_file)
    loader = Granete::SketchUpExtension::Assets::AssetLoader.new(
      downloader: downloader,
      cache: @cache
    )

    basis = {
      'x' => [1.0, 0.0, 0.0],
      'y' => [0.0, 1.0, 0.0],
      'z' => [0.0, 0.0, 1.0]
    }
    pos_mm = [100.0, 200.0, 300.0]

    instance = loader.load_asset_instance(
      @model, 'ast-legacy', @target_group, pos_mm,
      basis: basis,
      revision_id: 'rev-legacy-1'
    )
    refute_nil instance

    # Pose in host is strictly pos_mm / 25.4 and basis, unchanged by mount frame existence
    transform = instance.transformation
    assert_in_delta(100.0 / 25.4, transform.origin.x, 1e-4)
    assert_in_delta(200.0 / 25.4, transform.origin.y, 1e-4)
    assert_in_delta(300.0 / 25.4, transform.origin.z, 1e-4)

    assert_equal [1.0, 0.0, 0.0], transform.xaxis.to_a
    assert_equal [0.0, 1.0, 0.0], transform.yaxis.to_a
    assert_equal [0.0, 0.0, 1.0], transform.zaxis.to_a
  end
end
