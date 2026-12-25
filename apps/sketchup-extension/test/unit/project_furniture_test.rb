# frozen_string_literal: true

require 'json'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/logging'
require_relative '../../src/granete_for_sketchup/transport/adapter'
require_relative '../../src/granete_for_sketchup/transport/http_adapter'
require_relative '../../src/granete_for_sketchup/metadata/store'
require_relative '../../src/granete_for_sketchup/connection/model_binding'
require_relative '../../src/granete_for_sketchup/connection/transform_contract'
require_relative '../../src/granete_for_sketchup/connection/managed_furniture'
require_relative '../../src/granete_for_sketchup/connection/project_furniture_opening_contract'
require_relative '../../src/granete_for_sketchup/connection/project_furniture_contract'
require_relative '../../src/granete_for_sketchup/connection/host_reconciliation'
require_relative '../../src/granete_for_sketchup/connection/host_restore'
require_relative '../../src/granete_for_sketchup/connection/position_journal'
require_relative '../../src/granete_for_sketchup/connection/design_sync'
require_relative '../../src/granete_for_sketchup/connection/panel_state'
require_relative '../../src/granete_for_sketchup/connection/project_furniture'
require_relative '../../src/granete_for_sketchup/library/catalog_provider'
require_relative '../../src/granete_for_sketchup/library/layout_contract'
require_relative '../../src/granete_for_sketchup/library/authoring_resolve_contract'
require_relative '../../src/granete_for_sketchup/model/furniture_builder'

# Namespaced shorthands for readability.
MB = Granete::SketchUpExtension::Connection::ModelBinding
PF = Granete::SketchUpExtension::Connection::ProjectFurniture
PJ = Granete::SketchUpExtension::Connection::PositionJournal
MS = Granete::SketchUpExtension::Metadata::Store
LIB = Granete::SketchUpExtension::Library
FBUILDER = Granete::SketchUpExtension::Model::FurnitureBuilder

# #389 / DT-5 — Project Furniture panel + Place EXISTING FurnitureInstance.
# These tests pin the authority rules of the slice:
#   * identity: Place stamps the server furnitureInstanceId verbatim, never
#     mints/derives a new identity, and no business-object creation request
#     is ever issued (negative proof A);
#   * host state derives per furnitureInstanceId from project membership,
#     exact WorkingCopy intent and one top-level model scan;
#   * already-placed focuses instead of duplicating (proof D);
#   * cross-project/cross-org units cannot be placed (proofs E/F);
#   * the working-copy update merges — other items survive (proof G);
#   * backend failure rolls the local insertion back — no false success
#     (proof H);
#   * identity survives a fresh store read, like save/reopen (proof I).
class ProjectFurnitureTest < Minitest::Test
  PROJECT_ID = '41000000-0000-0000-0000-000000000001'
  PROJECT_B_ID = '41000000-0000-0000-0000-000000000002'
  DESIGN_ID = '52000000-0000-0000-0000-000000000001'
  REVISION_R1 = '53000000-0000-0000-0000-000000000001'
  REVISION_R2 = '53000000-0000-0000-0000-000000000002'
  DEFINITION_ID = '50000000-0000-0000-0000-0000000000d1'
  DEFINITION_ID_2 = '50000000-0000-0000-0000-0000000000d2'

  FI_1 = '51000000-0000-0000-0000-0000000000f1'
  FI_2 = '51000000-0000-0000-0000-0000000000f2'
  FI_3 = '51000000-0000-0000-0000-0000000000f3'
  FI_4 = '51000000-0000-0000-0000-0000000000f4'
  FI_FOREIGN = '51000000-0000-0000-0000-0000000000ff'

  # Model with attribute dictionaries so the REAL binding store and metadata
  # store both work — proving persistence semantics, not stubbed ones.
  class PlacerModel < SketchupStub::ModelStub
    include SketchupStub::AttributeContainer
  end

  # Models an OPEN nested editing context: active_entities points at another
  # component's entities (where a naive insert would nest the furniture).
  class NestedEditModel < PlacerModel
    def initialize
      super
      @nested_entities = SketchupStub::EntitiesStub.new
    end

    def active_entities
      @nested_entities
    end
  end

  class FakeAuth
    def configured?
      true
    end

    def authorization_header
      'Bearer test-token'
    end

    def refresh_if_needed; end
  end

  # Router-style transport fake: exact [method, path] responses plus a full
  # request journal for the negative proofs.
  class FakeTransport
    attr_reader :requests

    def initialize
      @requests = []
      @routes = {}
    end

    def configure?
      true
    end

    def respond(method, path, status, body)
      @routes[[method.to_s.upcase, path]] = { 'status' => status, 'body' => body }
    end

    def request(payload, authorization_header: nil)
      _ = authorization_header
      method = payload['method'].to_s.upcase
      path = payload['path']
      @requests << { 'method' => method, 'path' => path, 'body' => payload['body'], 'headers' => payload['headers'] }
      route = @routes[[method, path]]
      if route
        res_body = route['body'].respond_to?(:call) ? route['body'].call(payload) : route['body']
        return { 'status' => route['status'], 'body' => res_body }
      end

      raise Granete::SketchUpExtension::Transport::RequestError,
            "no route for #{method} #{path}"
    end

    def requests_for(method, path_pattern)
      @requests.select do |request|
        request['method'] == method && request['path'].match?(path_pattern)
      end
    end
  end

  class FakeCatalog
    attr_reader :definitions, :layout_resolves

    # #821 regression vocabulary: two distinct quoted board materials with
    # photographic textures, mirroring the commercial demo (Arauco Blanco
    # Frosty / Arauco Moscato). A third material exercises the edit target.
    LAYOUT_MATERIALS = {
      'white-id' => { 'id' => 'white-id', 'code' => 'ARA-BLA-FRO-15',
                      'name' => 'Arauco Blanco Frosty 15mm', 'color' => '#F3F7FA',
                      'texture' => '/textures/blanco.jpg' },
      'moscato-id' => { 'id' => 'moscato-id', 'code' => 'ARA-MOS-15',
                        'name' => 'Arauco Moscato 15mm', 'color' => '#8A694C',
                        'texture' => '/textures/moscato.jpg' },
      'white-2-id' => { 'id' => 'white-2-id', 'code' => 'ARA-BLA-NOV-15',
                        'name' => 'Arauco Blanco Nova 15mm', 'color' => '#EFEFE9',
                        'texture' => '/textures/blanco-nova.jpg' }
    }.freeze

    LAYOUT_ROLES = [
      { 'role' => 'INTERIOR', 'name' => 'Lateral' },
      { 'role' => 'FRENTES', 'name' => 'Puerta' }
    ].freeze

    PALETTE_FALLBACK = {
      'INTERIOR' => '#d4c4a8', 'FRENTES' => '#c4a574'
    }.freeze

    def initialize
      @layout_resolves = []
      @definitions = [
        {
          'furniture_definition_id' => DEFINITION_ID,
          'code' => 'BASE-600', 'name' => 'Gabinete Base 600', 'category' => 'kitchen_base',
          'version' => '1.0.0',
          'parameters' => [
            { 'name' => 'widthMm', 'label' => 'Ancho', 'type' => 'number', 'defaultValue' => 600, 'unit' => 'mm' },
            { 'name' => 'heightMm', 'label' => 'Alto', 'type' => 'number', 'defaultValue' => 720, 'unit' => 'mm' },
            { 'name' => 'depthMm', 'label' => 'Fondo', 'type' => 'number', 'defaultValue' => 560, 'unit' => 'mm' },
            { 'name' => 'shelfCount', 'label' => 'Entrepaños', 'type' => 'number', 'defaultValue' => 1 }
          ]
        }
      ]
    end

    def all_definitions
      @definitions
    end

    def find_definition(definition_id)
      @definitions.find { |d| d['furniture_definition_id'] == definition_id }
    end

    # Records the authoritative resolve the placement asked for (#620: the
    # quoted finish must reach the layout) and answers with a REAL parsed
    # NativeLayout (#821): per-role board materials + photographic textures
    # when the choice maps to a catalog material, palette fallback otherwise —
    # the exact server semantics of the material-aware resolve boundary.
    def resolved_native_layout(definition_id, parameters = {}, choices = {}, *)
      @layout_resolves << { 'definition_id' => definition_id,
                            'parameters' => parameters.dup, 'choices' => choices.dup }
      LIB::LayoutContract.parse!(layout_body(choices))
    end

    # Server-shaped resolved composition at the definition defaults: one board
    # per material role, carrying the chosen material's identity + texture.
    def layout_body(choices = {})
      {
        'furnitureDefinitionId' => DEFINITION_ID,
        'definitionName' => 'Gabinete Base 600',
        'transformContract' => 'granete.local-basis.v1',
        'dimensionsMm' => [600, 720, 560],
        'components' => LAYOUT_ROLES.each_with_index.map do |role_entry, index|
          board = {
            'componentInstanceId' => "st-#{role_entry['role'].downcase}-copy-#{index}",
            'componentDefinitionId' => "st-#{role_entry['role'].downcase}",
            'slotId' => role_entry['role'].downcase,
            'role' => role_entry['role'], 'optionRole' => role_entry['role'],
            'name' => role_entry['name'], 'kind' => 'board',
            'transform' => { 'translationMm' => [0, 0, index * 20] },
            'dimensionsMm' => [600, 15, 716],
            'widthMm' => 600, 'thicknessMm' => 15, 'lengthMm' => 716,
            'localTransform' => {
              'translationMm' => [0, 0, index * 20],
              'basis' => { 'x' => [1, 0, 0], 'y' => [0, 1, 0], 'z' => [0, 0, 1] }
            }
          }
          material = LAYOUT_MATERIALS[choices[role_entry['role']]]
          if material
            board.merge!(
              'materialId' => material['id'], 'materialCode' => material['code'],
              'materialName' => material['name'], 'materialColorHex' => material['color'],
              'materialTextureUrl' => material['texture'],
              'materialTextureTileWidthMm' => 600, 'materialTextureTileLengthMm' => 600
            )
          else
            board['materialColorHex'] = PALETTE_FALLBACK.fetch(role_entry['role'], '#c8b89a')
          end
          board
        end,
        'hardware' => []
      }
    end
  end

  # Materializes texture URLs as real local files — the contract a
  # successfully downloaded texture satisfies for MaterialApplier.
  class FakeTextureCache
    attr_reader :resolved_urls

    def initialize
      require 'tmpdir'
      @dir = Dir.mktmpdir('granete_pf_textures')
      @resolved_urls = []
    end

    def resolve_texture(url)
      return nil if url.nil? || url.to_s.strip.empty?

      @resolved_urls << url
      path = File.join(@dir, File.basename(url))
      File.binwrite(path, "TEXTURE-#{url}") unless File.file?(path)
      path
    end
  end

  class CountingStore
    attr_reader :reads

    def initialize(store)
      @store = store
      @reads = 0
    end

    def read(entity)
      @reads += 1
      @store.read(entity)
    end
  end

  # Moves the placed root to a FINAL user-chosen transform before confirm:
  # 1 m along +X and 90° about Z (mm/deg at the contract level).
  def finalize_position!(_model, fi_id, translation_mm = [1000, 0, 0])
    root = PF::ManagedFurniture.locate(@model, MS.new(@model), fi_id)['entity']
    root.transformation = Geom::Transformation.axes(
      Geom::Point3d.new(translation_mm[0] / 25.4, translation_mm[1] / 25.4,
                        (translation_mm[2] || 0) / 25.4),
      Geom::Vector3d.new(0, 1, 0), Geom::Vector3d.new(-1, 0, 0), Geom::Vector3d.new(0, 0, 1)
    )
    root
  end

  def setup
    @model = PlacerModel.new
    @transport = FakeTransport.new
    @catalog = FakeCatalog.new
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    stub_project_furniture(list_body)
    stub_working_copy(working_copy_body([]))

    @placer = build_placer
  end

  def test_place_existing_stamps_server_identity_and_never_creates_business_objects
    result = @placer.place(FI_1)
    assert result['ok'], "place failed: #{result.inspect}"
    # Honest intermediate: inserted, awaiting the user's final position.
    assert_equal 'pending_position', result['code']
    assert_equal FI_1, result['instanceId']
    # No working-copy write before the position is confirmed.
    assert_empty @transport.requests_for('PUT', %r{/working-copy}),
                 'the sync must wait for the final chosen transform'

    confirmed = @placer.confirm_placement(FI_1)
    assert confirmed['ok'], confirmed.inspect
    assert_equal 'placed', confirmed['code']

    # Negative proof A: the only backend calls are reads + the working-copy
    # PUT. No POST to furniture-instances ever happens.
    assert_empty @transport.requests_for('POST', %r{/furniture-instances}),
                 'place existing must never issue furniture-instance creation'
    assert_equal 1, @transport.requests_for('PUT', %r{/working-copy}).length

    # Local identity is the server identity, verbatim — no local `inst-` ref.
    placed = top_level_furniture(@model).first
    metadata = MS.new(@model).read(placed)
    assert_equal FI_1, metadata.dig('identity', 'furnitureInstanceId')
    assert_equal FI_1, metadata.dig('identity', 'instanceRef'),
                 'instanceRef must alias the server identity, not a second id'
    assert_equal PROJECT_ID, metadata.dig('identity', 'projectId')
    assert_equal DESIGN_ID, metadata.dig('identity', 'designId')
    assert_equal DEFINITION_ID, metadata.dig('intent', 'furnitureDefinitionId')
  end

  # #620: placing quote furniture must seed the finish the customer chose in
  # React — the quoted display material_choices drive the layout resolve, the
  # local placement intent and the confirmed working item, instead of the
  # user having to re-pick materials by hand.
  def test_place_existing_seeds_quoted_finish_from_instance_display
    quoted_finish = { 'INTERIOR' => 'mat-mdf-blanco', 'FRENTE' => 'mat-roble' }
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', display_choices: quoted_finish)])
    stub_working_copy(working_copy_body([]))

    result = @placer.place(FI_1)
    assert result['ok'], result.inspect

    # The authoritative layout resolve carried the quoted finish — never a
    # silent default-material resolve.
    resolve = @catalog.layout_resolves.last
    assert_equal quoted_finish, resolve['choices']

    # The local intent persists them so the confirmed working item keeps them.
    entity = top_level_furniture(@model).first
    metadata = MS.new(@model).read(entity)
    assert_equal quoted_finish, metadata['intent']['materialChoices']

    finalize_position!(@model, FI_1)
    confirmed = @placer.confirm_placement(FI_1)
    assert confirmed['ok'], confirmed.inspect

    put = @transport.requests_for('PUT', %r{/working-copy}).first
    assert_equal quoted_finish, put['body']['items'].first['material_choices']
  end

  # #821 regression — the acceptance sequence verbatim: the quoted finish
  # (INTERIOR=Blanco Frosty, FRENTES=Moscato, both with photographic
  # textures) must be PAINTED by the FIRST placement, before any edit, from a
  # real parsed NativeLayout — not merely recorded on the resolve call.
  def test_place_existing_paints_quoted_finish_and_textures_on_first_placement
    quoted_finish = { 'INTERIOR' => 'white-id', 'FRENTES' => 'moscato-id' }
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', display_choices: quoted_finish)])
    stub_working_copy(working_copy_body([]))
    texture_cache = FakeTextureCache.new
    placer = build_placer(texture_cache: texture_cache)

    result = placer.place(FI_1)
    assert result['ok'], result.inspect

    # The authoritative resolve carried the exact quoted finish.
    assert_equal quoted_finish, @catalog.layout_resolves.last['choices']

    root = PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)['entity']
    refute_nil root
    painted = painted_boards(root)
    assert_equal 2, painted.length

    interior = painted.find { |p| p[:role] == 'INTERIOR' }
    front = painted.find { |p| p[:role] == 'FRENTES' }

    # FIRST render, without touching anything: correct material identities
    # AND their photographic textures on the SketchUp Material objects.
    assert_equal 'Granete · Arauco Blanco Frosty 15mm', interior[:material].name
    assert_equal '#F3F7FA', interior[:material].color
    assert_equal 'blanco.jpg', File.basename(interior[:material].texture.filename)
    assert_equal 'Granete · Arauco Moscato 15mm', front[:material].name
    assert_equal '#8A694C', front[:material].color
    assert_equal 'moscato.jpg', File.basename(front[:material].texture.filename)
    assert_includes texture_cache.resolved_urls, '/textures/blanco.jpg'
    assert_includes texture_cache.resolved_urls, '/textures/moscato.jpg'

    # Child part metadata carries the resolved material binding role.
    assert_equal 'INTERIOR', interior.dig(:metadata, 'intent', 'materialBindingRole')
    assert_equal 'FRENTES', front.dig(:metadata, 'intent', 'materialBindingRole')
  end

  # #821 R1 regression — a PARTIAL WorkingCopy item overlays the frozen
  # quoted finish; it never silently deletes the commercial roles it does not
  # carry. Frozen INTERIOR=white/FRENTES=moscato + authored INTERIOR=black
  # must seed {INTERIOR: black, FRENTES: moscato}. A working item without a
  # local root routes to RESTORE, not place — so the composition is proven at
  # the exact seam the placer consumes (placement_inputs), matching the
  # reviewer's resolve-input invariant.
  def test_place_existing_partial_working_item_overlays_without_dropping_frozen_choices
    quoted_finish = { 'INTERIOR' => 'white-id', 'FRENTES' => 'moscato-id' }
    instance = PF::Contract.parse_instance!(
      'id' => FI_1, 'project_id' => PROJECT_ID, 'origin' => 'quote', 'lifecycle_status' => 'active',
      'version' => 1, 'furniture_definition_id' => DEFINITION_ID,
      'display' => { 'name' => 'Gabinete Base 600',
                     'dimensions_mm' => { 'width' => 600, 'height' => 720, 'depth' => 560 },
                     'material_choices' => quoted_finish }
    )
    service = PF::Service.new(transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new)
    partial_item = { 'furniture_instance_id' => FI_1,
                     'furniture_definition_id' => DEFINITION_ID,
                     'parameters' => { 'widthMm' => 600 },
                     'material_choices' => { 'INTERIOR' => 'black-id' } }
    @transport.respond(:get, "/designs/#{DESIGN_ID}/working-copy", 200,
                       working_copy_body([partial_item]))
    binding = MB::Binding.new(project_id: PROJECT_ID, design_id: DESIGN_ID, base_revision_id: REVISION_R1)

    _params, choices = PF::PlacementGuards.placement_inputs(
      service, PF::IntentStore.new, binding, instance, @catalog.find_definition(DEFINITION_ID)
    )

    assert_equal({ 'INTERIOR' => 'black-id', 'FRENTES' => 'moscato-id' }, choices,
                 'the partial authored item overlays; the frozen Moscato finish survives')

    # The composed map drives the authoritative resolve: the front board
    # still resolves Moscato with its photographic texture.
    layout = @catalog.resolved_native_layout(DEFINITION_ID, {}, choices)
    front = layout.boards.find { |b| b.option_role == 'FRENTES' }
    assert_equal 'moscato-id', front.material_id
    assert_equal '/textures/moscato.jpg', front.material_texture_url
  end

  # #977 — the owner repro: delete the unit, the auto-sync drops its working
  # item (#810 Caso 1), then re-place. Without the authoring snapshot the
  # unit re-entered with catalog defaults (no finishes, 600mm). The snapshot
  # the backend captured at the drop is the overlay: authored finishes,
  # lineage modes and dimensions survive the round trip.
  def test_replaced_unit_after_delete_seeds_finishes_modes_and_dims_from_authoring_snapshot
    snapshot = {
      'parameters' => { 'widthMm' => 650, 'shelfCount' => 2 },
      'material_choices' => { 'FRENTES' => 'moscato-id' },
      'material_choice_modes' => { 'FRENTES' => 'override' }
    }
    # Unquoted project: the display knows no finishes and only the module
    # default 600mm — everything authored lives in the snapshot.
    stub_project_furniture([instance_body(FI_1, 'design', display_choices: nil, display_dims: [600, 720, 560])
                              .merge('authoring_snapshot' => snapshot)])
    stub_working_copy(working_copy_body([]))

    result = @placer.place(FI_1, transformation: accepted_preview_transform)

    assert result['ok'], result.inspect
    located = PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)
    assert located['entity'], 'the unit is back in the file'

    resolve = @catalog.layout_resolves.last
    assert_equal 650, resolve['parameters']['widthMm'],
                 'the snapshot dims drove the resolve, not the 600 display default'
    assert_equal 2, resolve['parameters']['shelfCount']
    assert_equal({ 'FRENTES' => 'moscato-id' }, resolve['choices'],
                 'the snapshot finishes drove the resolve, not an empty unquoted display')

    metadata = MS.new(@model).read(located['entity'])
    # normalize_parameters completes definition defaults (height/depth); the
    # authored snapshot keys must all survive verbatim.
    snapshot['parameters'].each do |key, value|
      assert_equal value, metadata.dig('intent', 'parameters')[key],
                   "authored parameter #{key} survived the round trip"
    end
    assert_equal snapshot['material_choices'], metadata.dig('intent', 'materialChoices')
    assert_equal snapshot['material_choice_modes'], metadata.dig('intent', 'materialChoiceModes'),
                 'the #784 lineage rides the intent so the re-added item keeps its modes'
  end

  # #977 — a live working item still wins over the (older) snapshot: the
  # snapshot is the fallback for the delete→re-place lane only.
  def test_live_working_item_wins_over_stale_authoring_snapshot
    snapshot = {
      'parameters' => { 'widthMm' => 450 },
      'material_choices' => { 'FRENTES' => 'stale-id' }
    }
    instance = PF::Contract.parse_instance!(
      instance_body(FI_1, 'design', display_choices: nil)
        .merge('authoring_snapshot' => snapshot)
    )
    item = restore_item(parameters: { 'widthMm' => 650 },
                        choices: { 'FRENTES' => 'moscato-id' })
    item['material_choice_modes'] = { 'FRENTES' => 'override' }
    stub_working_copy(working_copy_body([item]))
    service = PF::Service.new(transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new)
    binding = MB::Binding.new(project_id: PROJECT_ID, design_id: DESIGN_ID, base_revision_id: REVISION_R1)

    params, choices, modes = PF::PlacementGuards.placement_inputs(
      service, PF::IntentStore.new, binding, instance, @catalog.find_definition(DEFINITION_ID)
    )

    assert_equal 600, params['widthMm'], 'the live-item lane keeps the display-seeded params'
    assert_equal({ 'FRENTES' => 'moscato-id' }, choices, 'the live item choices win')
    assert_equal({ 'FRENTES' => 'override' }, modes, 'the live item modes win')
  end

  # #977 — the snapshot contract parse is fail-closed: absent keeps every
  # recovery field nil; a malformed capture (unknown lineage mode) raises
  # instead of letting recovery guess.
  def test_parse_instance_authoring_snapshot_fail_closed
    base = instance_body(FI_1, 'design', display_choices: nil).slice(
      'id', 'project_id', 'origin', 'lifecycle_status', 'version'
    )

    plain = PF::Contract.parse_instance!(base.dup)
    assert_nil plain.authoring_parameters
    assert_nil plain.authoring_material_choices
    assert_nil plain.authoring_material_choice_modes

    snapshotted = PF::Contract.parse_instance!(base.merge(
                                                 'authoring_snapshot' => {
                                                   'parameters' => { 'widthMm' => 650 },
                                                   'material_choices' => { 'FRENTES' => 'mat-1' },
                                                   'material_choice_modes' => { 'FRENTES' => 'override' }
                                                 }
                                               ))
    assert_equal({ 'widthMm' => 650 }, snapshotted.authoring_parameters)
    assert_equal({ 'FRENTES' => 'mat-1' }, snapshotted.authoring_material_choices)
    assert_equal({ 'FRENTES' => 'override' }, snapshotted.authoring_material_choice_modes)

    e = assert_raises(PF::Contract::ContractError) do
      PF::Contract.parse_instance!(base.merge(
                                     'authoring_snapshot' => { 'material_choice_modes' => { 'FRENTES' => 'bogus' } }
                                   ))
    end
    assert_includes e.message, 'material_choice_modes'
  end

  # #821 R1 — the pending create-and-place intent composes with the frozen
  # finish under the SAME authority rule (it is a delta, not a full snapshot:
  # the roles it omits keep the commercial truth), and the FIRST render
  # through the real place flow keeps the Moscato texture.
  def test_place_existing_pending_intent_overlays_without_dropping_frozen_choices
    quoted_finish = { 'INTERIOR' => 'white-id', 'FRENTES' => 'moscato-id' }
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', display_choices: quoted_finish)])
    stub_working_copy(working_copy_body([]))
    intent_store = PF::IntentStore.new
    intent_store.store(FI_1, parameters: { 'widthMm' => 600 },
                             material_choices: { 'INTERIOR' => 'black-id' })
    texture_cache = FakeTextureCache.new
    placer = PF::Placer.new(
      model_provider: -> { @model },
      binding_store_factory: -> { MB::Store.new(@model) },
      model_binding_service: MB::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      service: PF::Service.new(transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new),
      metadata_store_factory: ->(_m) { MS.new(@model) },
      catalog_provider: @catalog,
      furniture_builder_factory: ->(m) { FBUILDER.new(metadata_store: MS.new(m), texture_cache: texture_cache) },
      intent_store: intent_store, logger: NullLogger.new
    )

    result = placer.place(FI_1)
    assert result['ok'], result.inspect

    assert_equal({ 'INTERIOR' => 'black-id', 'FRENTES' => 'moscato-id' },
                 @catalog.layout_resolves.last['choices'])

    # FIRST render through the real place flow: the door keeps the frozen
    # Moscato finish with its photographic texture.
    painted = painted_boards(PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)['entity'])
    front = painted.find { |p| p[:role] == 'FRENTES' }
    assert_equal 'Granete · Arauco Moscato 15mm', front[:material].name
    assert_equal 'moscato.jpg', File.basename(front[:material].texture.filename),
                 'the frozen Moscato finish must keep its photographic texture'
    assert_includes texture_cache.resolved_urls, '/textures/moscato.jpg'
  end

  # #821 regression — the second half of the acceptance sequence: changing
  # ONLY INTERIOR updates exactly that role; FRENTES keeps its material
  # identity and visual texture byte-for-byte, with no unrelated role churn.
  def test_update_of_only_interior_keeps_frentes_material_and_texture
    quoted_finish = { 'INTERIOR' => 'white-id', 'FRENTES' => 'moscato-id' }
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', display_choices: quoted_finish)])
    stub_working_copy(working_copy_body([]))
    texture_cache = FakeTextureCache.new
    placer = build_placer(texture_cache: texture_cache)

    assert placer.place(FI_1)['ok']
    root = PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)['entity']
    before = painted_boards(root)
    front_before = before.find { |p| p[:role] == 'FRENTES' }
    interior_before = before.find { |p| p[:role] == 'INTERIOR' }

    # The current authoring edit path: merged choices = persisted intent ∪
    # the single-role edit (dialog_controller#merged_material_choices), one
    # server resolve, in-place rebuild.
    persisted = MS.new(@model).read(root).dig('intent', 'materialChoices')
    merged = persisted.merge('INTERIOR' => 'white-2-id')
    layout = @catalog.resolved_native_layout(DEFINITION_ID,
                                             MS.new(@model).read(root).dig('intent', 'parameters'), merged)
    builder = FBUILDER.new(metadata_store: MS.new(@model), texture_cache: texture_cache)
    outcome = builder.update_furniture(@model, root, @catalog.find_definition(DEFINITION_ID),
                                       MS.new(@model).read(root).dig('intent', 'parameters'),
                                       resolved_layout: layout, material_choices: merged,
                                       transaction: false)
    assert outcome['success'], outcome.inspect

    after = painted_boards(root)
    front_after = after.find { |p| p[:role] == 'FRENTES' }
    interior_after = after.find { |p| p[:role] == 'INTERIOR' }

    # INTERIOR updated as requested…
    assert_equal 'Granete · Arauco Blanco Nova 15mm', interior_after[:material].name
    assert_equal 'blanco-nova.jpg', File.basename(interior_after[:material].texture.filename)
    refute_equal interior_before[:material].name, interior_after[:material].name

    # …FRENTES material identity and visual texture unchanged.
    assert_equal front_before[:material].name, front_after[:material].name
    assert_equal 'Granete · Arauco Moscato 15mm', front_after[:material].name
    assert_equal front_before[:material].texture.filename, front_after[:material].texture.filename
    assert_equal 'moscato.jpg', File.basename(front_after[:material].texture.filename)
  end

  # A WorkingCopy item without its root is missing_local, never an ordinary
  # placement. Until the dedicated restore slice exists, even a direct bridge
  # invocation must fail before inserting origin geometry or rewriting intent.
  def test_missing_local_cannot_use_the_normal_place_path
    stub_working_copy(working_copy_body([
                                          { 'furniture_instance_id' => FI_1,
                                            'furniture_definition_id' => DEFINITION_ID,
                                            'parameters' => { 'widthMm' => 600 },
                                            'material_choices' => { 'FRENTE' => 'mat-authored' },
                                            'transform' => { 'translation_mm' => [0.0, 0.0, 0.0],
                                                             'rotation_deg' => [0.0, 0.0, 0.0] } }
                                        ]))

    result = @placer.place(FI_1)
    refute result['ok']
    assert_equal 'host_reconciliation_required', result['code']
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  # The accepted #870 manual-placement gesture: 1 m along +X and 30 mm up.
  def accepted_preview_transform
    Geom::Transformation.axes(
      Geom::Point3d.new(1000 / 25.4, 0, 30 / 25.4),
      Geom::Vector3d.new(0, 1, 0), Geom::Vector3d.new(-1, 0, 0), Geom::Vector3d.new(0, 0, 1)
    )
  end

  # #870 — manual recovery of a missing unit (Colocar manualmente): the
  # SAME FurnitureInstance reenters placement through the explicit preview
  # transform, and its composition comes verbatim from the AUTHORIZED
  # WorkingCopy item — never re-seeded from the quoted display.
  def test_missing_local_manual_placement_uses_working_copy_inputs_and_same_identity
    item = restore_item(
      parameters: { 'widthMm' => 650, 'shelfCount' => 2 },
      choices: { 'FRENTES' => 'moscato-id' }
    )
    stub_working_copy(working_copy_body([item]))
    # The quoted display disagrees with the authorized item on BOTH axes:
    # width (600 vs 650) and frontal material (white-id vs moscato-id).
    stub_project_furniture([instance_body(FI_1, 'quote', display_choices: { 'FRENTES' => 'white-id' })])

    result = @placer.place(FI_1, transformation: accepted_preview_transform)

    assert result['ok'], result.inspect
    assert_equal 'pending_position', result['code']
    assert_equal FI_1, result['instanceId']

    located = PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)
    assert located['entity'], 'the missing unit is back in the file'
    assert_equal 1, located['duplicates'], 'exactly one root — never a second unit'

    stored = PF::TransformContract.from_host(located['entity'].transformation)
    assert_in_epsilon 1000.0, stored['translation_mm'][0], 1e-6
    assert_in_epsilon 30.0, stored['translation_mm'][2], 1e-6

    resolve = @catalog.layout_resolves.last
    assert_equal 650, resolve['parameters']['widthMm'],
                 'the item parameters drove the resolve, not the 600 display seed'
    assert_equal 2, resolve['parameters']['shelfCount']
    assert_equal({ 'FRENTES' => 'moscato-id' }, resolve['choices'],
                 'the item choices drove the resolve, not the quoted finish')

    metadata = MS.new(@model).read(located['entity'])
    assert_equal FI_1, metadata.dig('identity', 'furnitureInstanceId')
    assert_equal item['parameters'], metadata.dig('intent', 'parameters')
    assert_equal item['material_choices'], metadata.dig('intent', 'materialChoices')

    assert_empty @transport.requests_for('POST', %r{/furniture-instances}),
                 'manual recovery never creates furniture'
    assert_empty @transport.requests_for('PUT', %r{/working-copy}),
                 'the placer level owns no working-copy write (the preview commit convergence does)'
  end

  # #870 — the missing unit's preview preparation and its commit resolve
  # the SAME WorkingCopy-authoritative inputs: the pinned signature is
  # exactly what the commit re-answers.
  def test_missing_local_manual_preview_and_commit_share_working_copy_inputs
    stub_working_copy(working_copy_body([restore_item(parameters: { 'widthMm' => 650 })]))

    prepared = @placer.prepare_placement_preview(FI_1)
    assert prepared['ok'], prepared.inspect
    assert_equal 'preview_ready', prepared['code']
    assert_equal 650, @catalog.layout_resolves.last['parameters']['widthMm'],
                 'the preview resolves the item parameters, not the display seeds'

    result = @placer.place(FI_1, transformation: accepted_preview_transform,
                                 expected_layout_signature: prepared['layout_signature'])
    assert result['ok'], result.inspect
    assert_equal 1, PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)['duplicates']
    assert_empty @transport.requests_for('POST', %r{/furniture-instances})
  end

  def test_confirm_writes_working_item_with_final_transform
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', display_dims: [650, 720, 560])])
    stub_working_copy(working_copy_body([]))

    result = @placer.place(FI_1)
    assert result['ok'], result.inspect

    # The user FINALIZES the position: 1 m along +X, 90° about Z.
    finalize_position!(@model, FI_1, [1000, 0, 0])
    confirmed = @placer.confirm_placement(FI_1)
    assert confirmed['ok'], confirmed.inspect
    assert_equal 'placed', confirmed['code']

    put = @transport.requests_for('PUT', %r{/working-copy}).first
    item = put['body']['items'].first
    assert_equal FI_1, item['furniture_instance_id']
    assert_equal DEFINITION_ID, item['furniture_definition_id']
    # Quoted dimensions (server display) drove the rendered parameters, and
    # the working item carries exactly that persisted intent.
    assert_equal({ 'widthMm' => 650, 'heightMm' => 720, 'depthMm' => 560, 'shelfCount' => 1 },
                 item['parameters'])
    # The FINAL chosen transform reaches the working copy (mm/deg canonical).
    assert_equal 1000.0, item['transform']['translation_mm'][0]
    assert_in_delta 0.0, item['transform']['translation_mm'][1], 0.001
    assert_in_delta 90.0, item['transform']['rotation_deg'][2], 0.001
    # Technical locator is separate from business identity.
    locator = item['technical_client_locator']
    assert_equal 'sketchup_persistent_id', locator['kind']
    refute_equal FI_1, locator['value']
  end

  def test_confirm_omits_catalog_semver_and_preserves_placement_payload
    quoted_finish = { 'INTERIOR' => 'mat-mdf-blanco', 'FRENTE' => 'mat-roble' }
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', display_dims: [650, 720, 560],
                                                     display_choices: quoted_finish)])
    stub_working_copy(working_copy_body([]))

    assert @placer.place(FI_1)['ok']
    finalize_position!(@model, FI_1, [1000, 0, 0])
    result = @placer.confirm_placement(FI_1)
    assert result['ok'], result.inspect

    item = @transport.requests_for('PUT', %r{/working-copy}).first['body']['items'].first
    refute item.key?('definition_version'), 'catalog semver must not populate the integer revision field'
    assert_equal FI_1, item['furniture_instance_id']
    assert_equal DEFINITION_ID, item['furniture_definition_id']
    assert_equal 650, item.dig('parameters', 'widthMm')
    assert_equal quoted_finish, item['material_choices']
    assert_equal 1000.0, item.dig('transform', 'translation_mm', 0)
    assert_equal 'sketchup_persistent_id', item.dig('technical_client_locator', 'kind')
  end

  def test_place_preserves_other_working_items
    # Proof G: working copy already holds FI-2; placing FI-1 must not drop it.
    stub_working_copy(working_copy_body([
                                          { 'furniture_instance_id' => FI_2,
                                            'furniture_definition_id' => DEFINITION_ID,
                                            'parameters' => { 'widthMm' => 600 },
                                            'material_choices' => {},
                                            'transform' => { 'translation_mm' => [100.0, 0.0, 0.0],
                                                             'rotation_deg' => [0.0, 0.0, 0.0] } }
                                        ]))
    result = @placer.place(FI_1)
    assert result['ok'], result.inspect
    confirmed = @placer.confirm_placement(FI_1)
    assert confirmed['ok'], confirmed.inspect

    put = @transport.requests_for('PUT', %r{/working-copy}).first
    ids = put['body']['items'].map { |item| item['furniture_instance_id'] }
    assert_equal [FI_2, FI_1].sort, ids.sort, 'other working items must survive the merge'
  end

  def test_already_placed_focuses_existing_without_duplicates
    @placer.place(FI_1)
    assert @placer.confirm_placement(FI_1)['ok']

    # The server now holds the confirmed item (GET is the truth).
    stub_working_copy(working_copy_body([
                                          { 'furniture_instance_id' => FI_1,
                                            'parameters' => {}, 'material_choices' => {} }
                                        ]))
    roots_before = top_level_furniture(@model).length
    puts_before = @transport.requests_for('PUT', %r{/working-copy}).length
    result = @placer.place(FI_1)

    # Proof D: no duplicate root, no duplicate working item, honest success.
    assert result['ok'], result.inspect
    assert_equal 'already_placed', result['code']
    assert_equal roots_before, top_level_furniture(@model).length
    assert_equal puts_before, @transport.requests_for('PUT', %r{/working-copy}).length,
                 'second place must not rewrite the working copy again'
  end

  def test_identity_is_by_id_not_by_definition_or_dimensions
    # Proof B: three IDENTICAL units (same definition, same dims) stay three
    # distinct identities; placing FI-1 stamps only FI-1.
    result = @placer.place(FI_1)
    assert result['ok'], result.inspect

    placed = top_level_furniture(@model)
    assert_equal 1, placed.length
    metadata = MS.new(@model).read(placed.first)
    assert_equal FI_1, metadata.dig('identity', 'furnitureInstanceId')
    refute_equal FI_2, metadata.dig('identity', 'furnitureInstanceId')
  end

  def test_cross_project_unit_cannot_be_placed
    # Proof E: the authoritative list of project A does not contain a unit of
    # project B — placing it fails and nothing is inserted locally.
    result = @placer.place(FI_FOREIGN)

    refute result['ok']
    assert_equal 'not_found', result['code']
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_cross_project_payload_is_never_trusted_from_the_client
    # A foreign unit id is absent from the server list even when a local
    # payload tries to reference it directly: identity scope is server-side.
    foreign = @placer.place(FI_FOREIGN)
    refute foreign['ok']

    own = @placer.place(FI_1)
    assert own['ok']
    assert_equal FI_1, MS.new(@model).read(top_level_furniture(@model).first)
                         .dig('identity', 'furnitureInstanceId')
  end

  def test_cross_org_denial_fails_loud_without_local_insertion
    # Proof F: a 403 from the server (foreign org) must not place anything.
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 403,
                       { 'error' => { 'code' => 'forbidden', 'message' => 'sin permiso' } })

    result = @placer.place(FI_1)

    refute result['ok']
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_backend_failure_at_confirm_rolls_back_local_placement
    # Proof H: the working-copy PUT fails at confirm → the placed component
    # is erased and the failure is loud (no false local success).
    @transport.respond(:put, "/designs/#{DESIGN_ID}/working-copy", 400,
                       { 'error' => { 'code' => 'bad_request', 'message' => 'invalid request body' } })

    assert @placer.place(FI_1)['ok'], 'place itself does not touch the working copy'
    finalize_position!(@model, FI_1)
    result = @placer.confirm_placement(FI_1)

    refute result['ok']
    assert_equal 'sync_failed', result['code']
    assert_empty top_level_furniture(@model), 'failed sync must roll the local placement back'
    # The rollback purges the scoped generated part definitions (ADR-0004
    # purge scope); business identity never derived from them anyway.
    assert_empty(@model.definitions.select { |d| d.name.start_with?('Granete · Parte ·') })
  end

  # --- #1866: a drawn furniture is never lost ------------------------------

  def place_and_confirm!
    assert @placer.place(FI_1)['ok']
    finalize_position!(@model, FI_1)
    assert @placer.confirm_placement(FI_1)['ok']
    put = @transport.requests_for('PUT', %r{/working-copy}).last
    @transport.respond(:get, "/designs/#{DESIGN_ID}/working-copy", 200,
                       working_copy_body(put['body']['items'].map(&:dup)))
  end

  def respond_put(status, body)
    @transport.respond(:put, "/designs/#{DESIGN_ID}/working-copy", status, body)
  end

  def test_cancelling_never_erases_a_furniture_already_in_the_design
    place_and_confirm!

    result = @placer.cancel_placement(FI_1)

    assert_equal [false, 'already_in_design'], result.values_at('ok', 'code')
    assert_equal 1, top_level_furniture(@model).length
  end

  def test_a_refused_sync_keeps_a_furniture_already_in_the_design
    place_and_confirm!
    respond_put(400, { 'code' => 'BAD_REQUEST', 'message' => 'invalid' })

    result = @placer.confirm_placement(FI_1)

    assert_equal 'sync_failed', result['code']
    assert_equal FI_1, result['instanceId']
    assert_equal 1, top_level_furniture(@model).length
  end

  def test_a_transient_failure_keeps_the_new_placement_pending
    [500, 401].each do |status|
      assert @placer.place(FI_1)['ok']
      respond_put(status, { 'message' => 'x' })

      result = @placer.confirm_placement(FI_1)

      refute result['ok']
      assert_includes result['reason'], 'reintentar'
      assert_equal 1, top_level_furniture(@model).length, "status #{status}"
    end
  end

  def test_a_version_conflict_merges_once_over_the_fresh_design
    assert @placer.place(FI_1)['ok']
    attempts = 0
    transport = @transport
    accepted = transport.instance_variable_get(:@routes)[['PUT', "/designs/#{DESIGN_ID}/working-copy"]]
    transport.define_singleton_method(:request) do |payload, authorization_header: nil|
      if payload['method'].to_s.upcase == 'PUT' && (attempts += 1) == 1
        next { 'status' => 409, 'body' => { 'code' => 'VERSION_CONFLICT', 'message' => 'x' } }
      end

      super(payload, authorization_header: authorization_header)
    end
    refute_nil accepted

    assert @placer.confirm_placement(FI_1)['ok']
    assert_equal 2, attempts
  end

  def test_a_lasting_version_conflict_keeps_the_furniture
    assert @placer.place(FI_1)['ok']
    respond_put(409, { 'code' => 'VERSION_CONFLICT', 'message' => 'x' })

    refute @placer.confirm_placement(FI_1)['ok']
    assert_equal 1, top_level_furniture(@model).length
    assert_equal 2, @transport.requests_for('PUT', %r{/working-copy}).length
  end

  def test_stale_base_fails_loud_without_any_write
    # §15: binding base R1 vs authoritative R2 → stale_base, nothing written
    # locally or remotely.
    stub_binding_validation(base: REVISION_R2)

    result = @placer.place(FI_1)

    refute result['ok']
    assert_equal 'stale_base', result['code']
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_viewer_only_fails_loud_without_any_write
    # #1375: authoring_surface == 'proyectar' -> can_edit_working_copy is false -> viewer_only
    stub_binding_validation(can_edit_working_copy: false)

    result = @placer.place(FI_1)

    refute result['ok']
    assert_equal 'viewer_only', result['code']
    assert_includes result['reason'], 'Proyectar'
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_unbound_model_cannot_place
    placer = build_placer(model: PlacerModel.new) # fresh model without binding

    result = placer.place(FI_1)

    refute result['ok']
    assert_equal 'unbound', result['code']
    assert_empty @transport.requests
  end

  def test_terminal_unit_cannot_be_placed
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote', lifecycle: 'removed')])

    result = @placer.place(FI_1)

    refute result['ok']
    assert_equal 'terminal', result['code']
    assert_empty top_level_furniture(@model)
  end

  def test_cancel_reverts_local_insertion_without_working_copy_write
    assert @placer.place(FI_1)['ok']
    finalize_position!(@model, FI_1)

    result = @placer.cancel_placement(FI_1)

    assert result['ok'], result.inspect
    assert_equal 'cancelled', result['code']
    assert_empty top_level_furniture(@model), 'cancel must revert the local insertion'
    assert_empty @transport.requests_for('PUT', %r{/working-copy}),
                 'cancel must never write the working copy'
    # Cancel is idempotent when nothing remains.
    assert @placer.cancel_placement(FI_1)['ok']
  end

  def test_retry_place_while_pending_resumes_confirmation_without_duplicates
    assert @placer.place(FI_1)['ok']
    finalize_position!(@model, FI_1)

    result = @placer.place(FI_1)

    # Honest resume: the local root exists but was never synced — no second
    # root, no PUT, the user just confirms.
    assert result['ok'], result.inspect
    assert_equal 'pending_confirmation', result['code']
    assert_equal 1, top_level_furniture(@model).length

    assert @placer.confirm_placement(FI_1)['ok']
    put = @transport.requests_for('PUT', %r{/working-copy}).first
    ids = put['body']['items'].map { |item| item['furniture_instance_id'] }
    assert_equal [FI_1], ids, 'a retried placement syncs exactly one item'
  end

  def test_confirm_preserves_existing_authoritative_authoring_state
    # Gap 3 proof: the working copy ALREADY holds FI-001 with authoritative
    # authoring state; a fresh local placement (e.g. after reopen) may only
    # replace transform + technical locator.
    assert @placer.place(FI_1)['ok']
    stub_working_copy(working_copy_body([
                                          { 'furniture_instance_id' => FI_1,
                                            'furniture_definition_id' => DEFINITION_ID,
                                            'definition_version' => 7,
                                            'parameters' => { 'widthMm' => 888, 'shelfCount' => 2 },
                                            'material_choices' => { 'BODY' => 'mat-1', 'FRONT' => 'mat-2' },
                                            'transform' => { 'translation_mm' => [1.0, 2.0, 3.0],
                                                             'rotation_deg' => [0.0, 0.0, 0.0] },
                                            'room_id' => '60000000-0000-0000-0000-0000000000r1',
                                            'technical_client_locator' => { 'kind' => 'sketchup_persistent_id',
                                                                            'value' => 'old-locator' } }
                                        ]))
    finalize_position!(@model, FI_1, [1000, 0, 0])

    result = @placer.confirm_placement(FI_1)
    assert result['ok'], result.inspect

    put = @transport.requests_for('PUT', %r{/working-copy}).first
    items = put['body']['items']
    assert_equal 1, items.length, 'merge must not duplicate the working item'
    item = items.first
    # Authoritative authoring state preserved verbatim.
    assert_equal 7, item['definition_version']
    assert_equal({ 'widthMm' => 888, 'shelfCount' => 2 }, item['parameters'])
    assert_equal({ 'BODY' => 'mat-1', 'FRONT' => 'mat-2' }, item['material_choices'])
    assert_equal '60000000-0000-0000-0000-0000000000r1', item['room_id']
    # Placement-owned fields updated to the FINAL host values.
    assert_equal 1000.0, item['transform']['translation_mm'][0]
    refute_equal 'old-locator', item['technical_client_locator']['value']
  end

  def test_confirm_stamps_definition_version_for_new_working_copy_item
    # Gap 1 proof: FurnitureDefinition version = 7 -> Place existing FI -> Confirm
    # WorkingCopy item has furniture_definition_id = expected and definition_version = 7.
    @catalog.definitions.first['definition_version'] = 7
    stub_working_copy(working_copy_body([]))

    assert @placer.place(FI_1)['ok']
    result = @placer.confirm_placement(FI_1)
    assert result['ok'], result.inspect

    put = @transport.requests_for('PUT', %r{/working-copy}).first
    items = put['body']['items']
    assert_equal 1, items.length
    item = items.first
    assert_equal DEFINITION_ID, item['furniture_definition_id']
    assert_equal 7, item['definition_version']
  end

  def test_confirm_revalidates_terminal_instance_and_rolls_back_without_write
    # Gap 2 negative proof: unit becomes terminal before confirm -> FAIL LOUD,
    # roll back local placement, NO WorkingCopy write.
    assert @placer.place(FI_1)['ok']
    assert_equal 1, top_level_furniture(@model).length

    # Simulate FI-001 cancelled / deleted on the server before confirm.
    stub_project_furniture([instance_body(FI_1, 'quote', lifecycle: 'cancelled')])

    result = @placer.confirm_placement(FI_1)
    refute result['ok']
    assert_equal 'terminal', result['code']
    assert_empty top_level_furniture(@model), 'unconfirmed local placement must be rolled back'
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_confirm_revalidates_missing_instance_and_rolls_back_without_write
    # Gap 2 negative proof: unit removed from project entirely before confirm.
    assert @placer.place(FI_1)['ok']
    assert_equal 1, top_level_furniture(@model).length

    # Simulate FI-001 removed from server project instances before confirm.
    stub_project_furniture([])

    result = @placer.confirm_placement(FI_1)
    refute result['ok']
    assert_equal 'not_found', result['code']
    assert_empty top_level_furniture(@model), 'unconfirmed local placement must be rolled back'
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_confirm_without_local_root_fails_without_write
    result = @placer.confirm_placement(FI_1)

    refute result['ok']
    assert_equal 'not_placed', result['code']
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_stale_base_blocks_confirm_too
    assert @placer.place(FI_1)['ok']
    stub_binding_validation(base: REVISION_R2)

    result = @placer.confirm_placement(FI_1)

    refute result['ok']
    assert_equal 'stale_base', result['code']
    # Pre-PUT guard: nothing synced; the positioned root is KEPT so the user
    # can remediate the base and confirm again.
    assert_equal 1, top_level_furniture(@model).length
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_duplicate_local_roots_block_confirmation
    first = FBUILDER.new(metadata_store: MS.new(@model))
                    .place_existing_furniture(
                      @model, furniture_instance_id: FI_1,
                              definition: @catalog.find_definition(DEFINITION_ID),
                              parameters: {}, project_id: PROJECT_ID, design_id: DESIGN_ID
                    )
    assert first['success'], first.inspect
    duplicate = first['entity']
    @model.entities.add_instance(duplicate.definition, Geom::Transformation.new)
    MS.new(@model).write(@model.entities.instances.last, MS.new(@model).read(duplicate))

    assert_equal 'duplicate_detected', @placer.confirm_placement(FI_1)['code']
    assert_equal 'duplicate_detected', @placer.cancel_placement(FI_1)['code']
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_nested_editing_context_cannot_create_an_untraceable_root
    # Gap 2 proof: the user is INSIDE another component's editing context;
    # the FurnitureInstance root must still land TOP-LEVEL.
    nested_model = NestedEditModel.new
    write_binding(nested_model)
    placer = build_placer(model: nested_model)

    result = placer.place(FI_1)

    assert result['ok'], result.inspect
    assert_equal 'pending_position', result['code']
    roots = PF::ManagedFurniture.locate(nested_model, MS.new(nested_model), FI_1)
    assert roots['entity'], 'ManagedFurniture must find the root after nested-context placement'
    assert_equal 1, roots['duplicates']
    assert_includes nested_model.entities.instances, roots['entity'],
                    'the root must live in the model root entities'
    refute nested_model.active_entities.instances.include?(roots['entity']),
           'the root must NOT be nested inside the open editing context'

    # Retry resumes; confirm completes with the final transform.
    assert_equal 'pending_confirmation', placer.place(FI_1)['code']
    root = PF::ManagedFurniture.locate(nested_model, MS.new(nested_model), FI_1)['entity']
    root.transformation = Geom::Transformation.translation(Geom::Vector3d.new(500.0 / 25.4, 0, 0))
    assert placer.confirm_placement(FI_1)['ok']
    put = @transport.requests_for('PUT', %r{/working-copy}).first
    assert_equal 500.0, put['body']['items'].first['transform']['translation_mm'][0]
  end

  def test_duplicate_local_roots_block_placement_instead_of_minting_identity
    # §20: two roots sharing one furnitureInstanceId is #391's invalid steady
    # state — never place a third copy, never create a new identity.
    first = FBUILDER.new(metadata_store: MS.new(@model))
                    .place_existing_furniture(
                      @model, furniture_instance_id: FI_1,
                              definition: @catalog.find_definition(DEFINITION_ID),
                              parameters: {}, project_id: PROJECT_ID, design_id: DESIGN_ID
                    )
    assert first['success'], first.inspect
    duplicate = first['entity']
    @model.active_entities.add_instance(duplicate.definition, Geom::Transformation.new)
    # The copied root still carries FI_1's identity (copy/paste behavior).
    MS.new(@model).write(@model.active_entities.instances.last,
                         MS.new(@model).read(duplicate))

    result = @placer.place(FI_1)

    refute result['ok']
    assert_equal 'duplicate_detected', result['code']
  end

  def test_identity_survives_fresh_store_read_like_reopen
    # Proof I: a NEW store instance over the same model (what save/close/
    # reopen produces) still resolves the unit identity.
    @placer.place(FI_1)

    reopened_store = MS.new(@model)
    located = PF::ManagedFurniture.locate(@model, reopened_store, FI_1)
    assert located['entity'], 'placed unit must be locatable after reopen'
    assert_equal 1, located['duplicates']
  end

  def test_locate_keeps_legacy_identity_only_metadata_compatibility
    entity = @model.entities.add_group
    MS.new(@model).write(entity, {
                           'namespace' => 'com.granete.sketchup_extension', 'metadataVersion' => 1,
                           'kind' => 'componentInstance',
                           'identity' => { 'furnitureInstanceId' => FI_1 }
                         })

    located = PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)

    assert_same entity, located['entity']
    assert_equal 1, located['duplicates']
  end

  def test_panel_reconciles_all_authorities_with_one_host_scan
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200,
                       [instance_body(FI_1, 'quote'), instance_body(FI_2, 'quote'),
                        instance_body(FI_3, 'quote', display_name: 'Torre horno',
                                                     definition_id: DEFINITION_ID_2),
                        instance_body(FI_4, 'design', definition_id: DEFINITION_ID_2)])
    stub_working_copy(working_copy_body([
                                          { 'furniture_instance_id' => FI_2,
                                            'parameters' => {}, 'material_choices' => {} },
                                          { 'furniture_instance_id' => FI_3,
                                            'furniture_definition_id' => DEFINITION_ID_2,
                                            'parameters' => {}, 'material_choices' => {},
                                            'transform' => { 'translation_mm' => [0.0, 0.0, 0.0],
                                                             'rotation_deg' => [0.0, 0.0, 0.0] } }
                                        ]))
    create_managed_root(FI_1)
    create_managed_root(FI_3, definition_id: DEFINITION_ID_2)
    store = CountingStore.new(MS.new(@model))
    reconciliation = PF::HostReconciliation.new(
      model_provider: -> { @model }, binding_store_factory: -> { MB::Store.new(@model) },
      service: @placer.service, metadata_store_factory: ->(_model) { store }, logger: NullLogger.new
    )

    panel = PF::PanelState.build_panel_payload(reconciliation: reconciliation, catalog_provider: @catalog)

    assert_equal 'connected', panel['state']
    assert_equal @model.entities.to_a.length, store.reads, 'each top-level root must be read exactly once'
    assert_equal 4, panel['items'].length
    assert_equal 3, panel['pending']
    assert_equal 1, panel['placed']
    assert_equal 2, panel['attention']

    by_id = panel['items'].to_h { |row| [row['id'], row] }
    assert by_id[FI_1]['unitIndex'] == 1 && by_id[FI_1]['unitTotal'] == 2
    assert by_id[FI_2]['unitIndex'] == 2 && by_id[FI_2]['unitTotal'] == 2
    assert_equal 'pending_confirmation', by_id[FI_1]['reconciliationState']
    assert_equal 'missing_local', by_id[FI_2]['reconciliationState']
    assert_equal 'present_synced', by_id[FI_3]['reconciliationState']
    assert_equal 'unplaced', by_id[FI_4]['reconciliationState']
    assert_equal 'Gabinete Base 600', by_id[FI_1]['name']
    assert_equal 'Torre horno', by_id[FI_3]['name']
  end

  def test_reconciliation_is_transform_aware
    stub_project_furniture([instance_body(FI_1, 'quote')])
    stub_working_copy(working_copy_body([
                                          { 'furniture_instance_id' => FI_1,
                                            'parameters' => {}, 'material_choices' => {},
                                            'transform' => { 'translation_mm' => [0.0, 0.0, 0.0],
                                                             'rotation_deg' => [0.0, 0.0, 0.0] } }
                                        ]))
    create_managed_root(FI_1)

    panel = @placer.panel
    by_id = panel['items'].to_h { |row| [row['id'], row] }
    assert_equal 'present_synced', by_id[FI_1]['reconciliationState']
    assert panel['clean']

    finalize_position!(@model, FI_1, [500, 0, 0])

    panel_after_move = @placer.panel
    by_id_after = panel_after_move['items'].to_h { |row| [row['id'], row] }
    assert_equal 'pending_confirmation', by_id_after[FI_1]['reconciliationState']
    assert_equal 'la posición local difiere de Granete; sincronización pendiente', by_id_after[FI_1]['reason']
    refute panel_after_move['clean']
  end

  def test_duplicate_terminal_orphan_and_incompatible_states_fail_closed
    stub_project_furniture([instance_body(FI_1, 'quote'),
                            instance_body(FI_2, 'design', lifecycle: 'removed'),
                            instance_body(FI_3, 'design'),
                            instance_body(FI_4, 'design', lifecycle: 'cancelled')])
    stub_working_copy(working_copy_body([{ 'furniture_instance_id' => FI_2,
                                           'parameters' => {}, 'material_choices' => {} }]))
    create_managed_root(FI_1)
    create_managed_root(FI_1)
    create_managed_root(FI_FOREIGN)
    create_managed_root(FI_3, project_id: PROJECT_B_ID)
    invalid = @model.entities.add_group
    MS.new(@model).write(invalid, {
                           'namespace' => 'com.granete.sketchup_extension', 'metadataVersion' => 1,
                           'kind' => 'furnitureInstance', 'identity' => { 'instanceRef' => 'local-only' }
                         })

    panel = @placer.panel
    states = panel['items'].to_h { |row| [row['id'], row['reconciliationState']] }
    assert_equal 'duplicate_local', states[FI_1]
    assert_equal 'terminal_or_orphan_local', states[FI_2]
    assert_equal 'terminal_or_orphan_local', states[FI_FOREIGN]
    assert_equal 'incompatible', states[FI_3]
    refute states.key?(FI_4), 'an inert terminal instance is outside the active reconciliation universe'
    assert_includes states.values, 'unknown'
    refute panel['clean']
  end

  # The synchronize button settles the copies: it must be enabled for them.
  def test_pending_copies_count_as_local_changes
    stub_project_furniture([instance_body(FI_1, 'quote')])
    create_managed_root(FI_1)
    create_managed_root(FI_1)
    assert_equal 1, @placer.panel['dirty']

    first, second = @model.entities.instances
    @model.entities.erase_entities([second])
    metadata = MS.new(@model).read(first)
    metadata['identity']['duplicateStatus'] = 'unresolved'
    MS.new(@model).write(first, metadata)
    stub_working_copy(working_copy_body([wc_item(FI_1)]))
    row = @placer.panel['items'].first
    assert_equal ['present_synced', true], row.values_at('reconciliationState', 'copyPending')
    assert_equal 1, @placer.panel['dirty']
  end

  def test_panel_distinct_error_states
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 401,
                       { 'error' => { 'code' => 'unauthorized' } })
    assert_equal 'unauthenticated', @placer.panel['state']

    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 403,
                       { 'error' => { 'code' => 'forbidden' } })
    assert_equal 'unauthorized', @placer.panel['state']

    unbound_placer = build_placer(model: PlacerModel.new)
    assert_equal 'unbound', unbound_placer.panel['state']
  end

  def test_contract_parsers_fail_closed
    assert_raises(PF::Contract::ContractError) do
      PF::Contract.parse_instances!([{ 'id' => 'not-a-uuid' }])
    end
    assert_raises(PF::Contract::ContractError) do
      PF::Contract.parse_instances!([{ 'id' => FI_1, 'lifecycle_status' => 'weird',
                                       'origin' => 'quote', 'project_id' => PROJECT_ID }])
    end
    # #620: the quoted finish is parsed fail-closed — a non-string choice
    # value raises instead of guessing.
    assert_raises(PF::Contract::ContractError) do
      PF::Contract.parse_instances!([{ 'id' => FI_1, 'lifecycle_status' => 'active',
                                       'origin' => 'quote', 'project_id' => PROJECT_ID,
                                       'display' => { 'material_choices' => { 'INTERIOR' => 5 } } }])
    end
    assert_raises(PF::Contract::ContractError) do
      PF::Contract::WorkingCopyContract.parse_working_copy!({ 'items' => 'nope' })
    end
    assert_raises(PF::Contract::ContractError) do
      PF::Contract::WorkingCopyContract.parse_working_copy!(
        { 'design_id' => DESIGN_ID, 'project_id' => PROJECT_ID,
          'items' => [{ 'furniture_instance_id' => 'bad' }] }
      )
    end

    # Positive mirror: a quoted finish surfaces on the parsed instance, and
    # absent/empty stays nil (no invented empty-map truth).
    parsed = PF::Contract.parse_instances!(
      [instance_body(FI_1, 'quote', display_choices: { 'FRENTE' => 'mat-roble' })]
    ).first
    assert_equal({ 'FRENTE' => 'mat-roble' }, parsed.display_material_choices)
    plain = PF::Contract.parse_instances!([instance_body(FI_2, 'quote')]).first
    assert_nil plain.display_material_choices
  end

  # #784 R3: the server-side inheritance projection (material-provenance
  # read model) is the ONLY badge authority. The parser keeps the fields
  # the plugin renders (per-item role inheritance) and rejects unknown
  # modes fail-closed.
  def test_design_inheritance_projection_parses_fail_closed
    body = {
      'design_id' => DESIGN_ID, 'project_id' => PROJECT_ID,
      'authoring_defaults' => { 'materialChoices' => { 'INTERIOR' => 'mat-roble' } },
      'inheritance_summary' => [{ 'role' => 'INTERIOR', 'items' => 2, 'design_backed' => 1,
                                  'definition_backed' => 0,
                                  'needs_rollout' => 1, 'design_current' => 0, 'overridden' => 1 }],
      'items' => [
        { 'furniture_instance_id' => FI_1,
          'furniture_definition_id' => DEFINITION_ID,
          'inheritance' => [
            { 'role' => 'INTERIOR', 'mode' => 'design', 'applied_material_id' => 'mat-blanco',
              'design_default_material_id' => 'mat-roble', 'needs_rollout' => true },
            { 'role' => 'FRENTE', 'mode' => 'override', 'applied_material_id' => 'mat-negro',
              'needs_rollout' => false }
          ] }
      ]
    }
    parsed = PF::DesignInheritanceContract.parse!(body)
    assert_equal DESIGN_ID, parsed.design_id
    assert_equal 1, parsed.inheritance_summary.length
    summary = parsed.inheritance_summary.first
    assert_equal 'INTERIOR', summary.role
    assert_equal 2, summary.items
    assert_equal 0, summary.definition_backed
    assert_equal 1, summary.needs_rollout
    assert_equal 1, summary.overridden

    item = parsed.items.first
    assert_equal FI_1, item.furniture_instance_id
    assert_equal DEFINITION_ID, item.furniture_definition_id
    interior = item.inheritance.first
    assert_equal 'design', interior.mode
    assert_equal 'mat-roble', interior.design_default_material_id
    assert interior.needs_rollout
    refute item.inheritance.last.needs_rollout

    bad_shapes = [
      body.merge('inheritance_summary' => 'nope'),
      body.merge('inheritance_summary' => [{ 'role' => '', 'items' => 1, 'design_backed' => 1,
                                             'definition_backed' => 0,
                                             'needs_rollout' => 0, 'design_current' => 1, 'overridden' => 0 }]),
      body.merge('inheritance_summary' => [{ 'role' => 'INTERIOR', 'items' => 1, 'design_backed' => 1,
                                             'needs_rollout' => 0, 'design_current' => 0, 'overridden' => 0 }]),
      body.merge('inheritance_summary' => [{ 'role' => 'INTERIOR', 'items' => -1, 'design_backed' => 0,
                                             'definition_backed' => 0,
                                             'needs_rollout' => 0, 'design_current' => 0, 'overridden' => 0 }]),
      body.merge('items' => 'nope'),
      body.merge('items' => [{ 'furniture_instance_id' => 'bad', 'inheritance' => [] }]),
      body.merge('items' => [{ 'furniture_instance_id' => FI_1, 'furniture_definition_id' => '',
                               'inheritance' => [] }]),
      body.merge('items' => [{ 'furniture_instance_id' => FI_1,
                               'inheritance' => [{ 'role' => 'INTERIOR', 'mode' => 'inherited',
                                                   'applied_material_id' => 'x', 'needs_rollout' => false }] }]),
      body.merge('items' => [{ 'furniture_instance_id' => FI_1,
                               'inheritance' => [{ 'role' => '', 'mode' => 'design',
                                                   'applied_material_id' => 'x', 'needs_rollout' => false }] }]),
      # Final review hardening: a PRESENT material_choice_modes must be a
      # valid object of known modes — never silently dropped to nil.
      body.merge('items' => [{ 'furniture_instance_id' => FI_1, 'inheritance' => [],
                               'material_choice_modes' => 'nope' }]),
      body.merge('items' => [{ 'furniture_instance_id' => FI_1, 'inheritance' => [],
                               'material_choice_modes' => { 'INTERIOR' => 'inherited' } }]),
      # needs_rollout must be a real boolean when present.
      body.merge('items' => [{ 'furniture_instance_id' => FI_1,
                               'inheritance' => [{ 'role' => 'INTERIOR', 'mode' => 'design',
                                                   'applied_material_id' => 'x',
                                                   'needs_rollout' => 'true' }] }])
    ]
    bad_shapes.each do |shape|
      assert_raises(PF::Contract::ContractError, "must reject #{shape['items'].inspect}") do
        PF::DesignInheritanceContract.parse!(shape)
      end
    end
  end

  # #784 R4: Fail-closed parsing of POST /api/designs/:design_id/effective-materials response
  def test_effective_materials_contract_parsing_fail_closed
    valid = {
      'furnitureDefinitionId' => DEFINITION_ID,
      'materialChoices' => { 'INTERIOR' => 'mat-white', 'FRENTES' => 'mat-oak', 'FONDO' => 'mat-hdf' },
      'materialChoiceModes' => { 'INTERIOR' => 'design', 'FRENTES' => 'override', 'FONDO' => 'definition' }
    }
    parsed = PF::EffectiveMaterialsContract.parse!(valid)
    assert_equal DEFINITION_ID, parsed.furniture_definition_id
    assert_equal({ 'INTERIOR' => 'mat-white', 'FRENTES' => 'mat-oak', 'FONDO' => 'mat-hdf' }, parsed.material_choices)
    assert_equal({ 'INTERIOR' => 'design', 'FRENTES' => 'override', 'FONDO' => 'definition' },
                 parsed.material_choice_modes)

    bad_shapes = [
      'not a hash',
      valid.merge('furnitureDefinitionId' => ''),
      valid.merge('materialChoices' => 'nope'),
      valid.merge('materialChoiceModes' => 'nope'),
      valid.merge('materialChoices' => { 'INTERIOR' => 'mat-white' }),
      valid.merge('materialChoiceModes' => { 'INTERIOR' => 'design', 'FRENTES' => 'invalid_mode' }),
      valid.merge('materialChoices' => { '' => 'mat-white', 'FRENTES' => 'mat-oak' })
    ]
    bad_shapes.each do |shape|
      assert_raises(PF::Contract::ContractError) do
        PF::EffectiveMaterialsContract.parse!(shape)
      end
    end
  end

  # #784 R4: A new furniture insertion into a bound design inherits Design defaults with mode=design
  def test_new_furniture_insertion_inherits_design_defaults_with_mode_design
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))
    stub_project_furniture([instance_body(FI_1, 'design')])
    stub_working_copy(working_copy_body([]))

    # Server effective materials: INTERIOR and FRENTES inherit design defaults;
    # FONDO has no compatible design default and materializes the curated
    # definition fallback with mode=definition (not a user exception).
    @transport.respond(
      :post, "/designs/#{DESIGN_ID}/effective-materials", 200,
      {
        'furnitureDefinitionId' => DEFINITION_ID,
        'materialChoices' => { 'INTERIOR' => 'white-id', 'FRENTES' => 'moscato-id', 'FONDO' => 'hdf-id' },
        'materialChoiceModes' => { 'INTERIOR' => 'design', 'FRENTES' => 'design', 'FONDO' => 'definition' }
      }
    )

    create_res = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: { 'widthMm' => 600 },
      material_choices: {},
      idempotency_key: 'idem-r4-design-defaults'
    )
    assert create_res['ok']

    confirm_res = @placer.confirm_placement(FI_1)
    assert confirm_res['ok']

    put_req = @transport.requests.find { |r| r['method'] == 'PUT' && r['path'] == "/designs/#{DESIGN_ID}/working-copy" }
    refute_nil put_req
    item = put_req['body']['items'].first
    assert_equal({ 'INTERIOR' => 'white-id', 'FRENTES' => 'moscato-id', 'FONDO' => 'hdf-id' }, item['material_choices'])
    assert_equal({ 'INTERIOR' => 'design', 'FRENTES' => 'design', 'FONDO' => 'definition' },
                 item['material_choice_modes'])
  end

  # #784 R4 review: an empty definition id fails locally (same code as the
  # catalog resolve) without paying the effective-materials roundtrip.
  def test_create_and_place_with_empty_definition_fails_locally
    res = @placer.create_and_place(definition_id: '  ', parameters: {}, material_choices: {})
    refute res['ok']
    assert_equal 'definition_unavailable', res['code']
    assert_empty @transport.requests.select { |r| r['path'].to_s.include?('effective-materials') },
                 'no effective-materials call for an empty definition id'

    res_preview = @placer.prepare_catalog_preview(definition_id: '', parameters: {}, material_choices: {})
    refute res_preview['ok']
    assert_equal 'definition_unavailable', res_preview['code']
  end

  # #784 R4: A new furniture insertion with an explicit override marks touched role as override and untouched as design
  def test_new_furniture_insertion_with_explicit_override_marks_roles_correctly
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))
    stub_project_furniture([instance_body(FI_1, 'design')])
    stub_working_copy(working_copy_body([]))

    # User only overrode FRENTES; INTERIOR was untouched and inherits from Design
    @transport.respond(:post, "/designs/#{DESIGN_ID}/effective-materials", 200, lambda { |req|
      overrides = req.dig('body', 'materialChoices') || {}
      assert_equal({ 'FRENTES' => 'white-2-id' }, overrides)
      {
        'furnitureDefinitionId' => DEFINITION_ID,
        'materialChoices' => { 'INTERIOR' => 'white-id', 'FRENTES' => 'white-2-id' },
        'materialChoiceModes' => { 'INTERIOR' => 'design', 'FRENTES' => 'override' }
      }
    })

    create_res = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: { 'widthMm' => 600 },
      material_choices: { 'INTERIOR' => 'white-id', 'FRENTES' => 'white-2-id' },
      material_overrides: { 'FRENTES' => 'white-2-id' },
      idempotency_key: 'idem-r4-override'
    )
    assert create_res['ok']

    confirm_res = @placer.confirm_placement(FI_1)
    assert confirm_res['ok']

    put_req = @transport.requests.find { |r| r['method'] == 'PUT' && r['path'] == "/designs/#{DESIGN_ID}/working-copy" }
    refute_nil put_req
    item = put_req['body']['items'].first
    assert_equal({ 'INTERIOR' => 'white-id', 'FRENTES' => 'white-2-id' }, item['material_choices'])
    assert_equal({ 'INTERIOR' => 'design', 'FRENTES' => 'override' }, item['material_choice_modes'])
  end

  # #784 R1: the durable Design authoring defaults travel on the working
  # copy header. The parser must keep them (fail-closed on malformed
  # shapes), normalize absence to the canonical empty map, and never touch
  # the verbatim workingVersion token.
  def test_working_copy_authoring_defaults_parse_canonical_and_fail_closed
    body = working_copy_body([])
    body['authoring_defaults'] = { 'materialChoices' => { 'INTERIOR' => 'mat-white' } }
    parsed = PF::Contract::WorkingCopyContract.parse_working_copy!(body)
    assert_equal({ 'INTERIOR' => 'mat-white' }, parsed.authoring_defaults)
    assert_equal '2026-09-03T00:00:00Z', parsed.updated_at

    canonical = PF::Contract::WorkingCopyContract.parse_working_copy!(working_copy_body([]))
    assert_equal({}, canonical.authoring_defaults, 'absent defaults parse as canonical empty map')

    malformed = [
      { 'authoring_defaults' => [] },
      { 'authoring_defaults' => { 'materialChoices' => [] } },
      { 'authoring_defaults' => { 'materialChoices' => { 'INTERIOR' => 18 } } },
      { 'authoring_defaults' => { 'materialChoices' => { '' => 'mat-white' } } },
      { 'authoring_defaults' => { 'hardwareChoices' => {} } }
    ]
    malformed.each do |override|
      body = working_copy_body([])
      body.merge!(override)
      assert_raises(PF::Contract::ContractError, "must reject #{override.inspect}") do
        PF::Contract::WorkingCopyContract.parse_working_copy!(body)
      end
    end
  end

  # #1342 follow-up — the #1344 DTO widening rides `opening` (the design's
  # durable selection with its frozen pin) inside authoring_defaults. The
  # plugin's transport contract must ACCEPT and expose it (read-only) —
  # rejecting it 500'd every gola design's Inspector card in the real host.
  def test_working_copy_authoring_defaults_accepts_opening_selection
    body = working_copy_body([])
    body['authoring_defaults'] = { 'materialChoices' => { 'INTERIOR' => 'mat-white' } }
    body['authoring_defaults']['opening'] = {
      'system' => 'gola',
      'profileId' => 'profile.gola-italiano.tira',
      'placements' => ['top'],
      'profilePin' => {
        'profileCode' => 'GOLA-ITALIANO',
        'frontReductionMm' => 33,
        'gripClearanceMm' => 2,
        'doorReductionMm' => 35,
        'datasheetStatus' => 'verified',
        'profileHeightMm' => 70,
        'profileDepthMm' => 15,
        'compatiblePlacements' => ['top'],
        'bodyModifiers' => [
          { 'role' => 'door', 'bevel_angle_deg' => 45, 'bevel_size_mm' => 13, 'bevel_at' => 'top_front' }
        ],
        'bom' => { 'profileVersion' => 7, 'members' => {} }
      }
    }

    parsed = PF::Contract::WorkingCopyContract.parse_working_copy!(body)
    opening = parsed.opening
    refute_nil opening, 'the opening selection must travel on the working copy'
    assert_equal 'gola', opening['system']
    assert_equal 'GOLA-ITALIANO', opening.dig('profilePin', 'profileCode')
    # The choices consumers keep their exact shape.
    assert_equal body['authoring_defaults']['materialChoices'], parsed.authoring_defaults

    # Fail-closed envelope: unknown keys at the SELECTION level reject.
    body['authoring_defaults']['opening']['manufacturer'] = 'nope'
    assert_raises(PF::Contract::ContractError) do
      PF::Contract::WorkingCopyContract.parse_working_copy!(body)
    end
    body['authoring_defaults']['opening'].delete('manufacturer')

    # The pin's payload is server-owned read-only data: unknown extra keys
    # pass through verbatim (the frozen slice belongs to the server's
    # contract; enumerating it here broke on every honest addition).
    body['authoring_defaults']['opening']['profilePin']['futureField'] = 1
    reparsed = PF::Contract::WorkingCopyContract.parse_working_copy!(body)
    assert_equal 1, reparsed.opening.dig('profilePin', 'futureField')
  end

  def test_transform_contract_conversions
    identity = PF::TransformContract.from_host(Geom::Transformation.new)
    assert_equal({ 'translation_mm' => [0.0, 0.0, 0.0], 'rotation_deg' => [0.0, 0.0, 0.0] }, identity)

    # mm ⇄ inches roundtrip: 1 m on X.
    translated = Geom::Transformation.translation(Geom::Vector3d.new(1000 / 25.4, 0, 0))
    contract = PF::TransformContract.from_host(translated)
    assert_in_delta 1000.0, contract['translation_mm'][0], 0.001

    rebuilt = PF::TransformContract.to_host(contract)
    assert_in_delta (1000 / 25.4), rebuilt.origin.x, 1e-6

    # 90° about Z: X axis → world Y.
    ninety = Geom::Transformation.axes(
      Geom::Point3d.new(0, 0, 0),
      Geom::Vector3d.new(0, 1, 0), Geom::Vector3d.new(-1, 0, 0), Geom::Vector3d.new(0, 0, 1)
    )
    rotated = PF::TransformContract.from_host(ninety)
    assert_in_delta 90.0, rotated['rotation_deg'][2], 1e-3
    assert_in_delta 0.0, rotated['rotation_deg'][0], 1e-3

    roundtrip = PF::TransformContract.to_host(rotated)
    assert_in_delta 0.0, roundtrip.xaxis.x, 1e-6
    assert_in_delta 1.0, roundtrip.xaxis.y, 1e-6
  end

  # #390 / DT-6 tests: design-first flow from catalog creating backend FurnitureInstance first.
  def test_service_create_furniture_instance_posts_with_idempotency_key_and_returns_instance
    service = PF::Service.new(transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))

    instance = service.create_furniture_instance(
      PROJECT_ID,
      definition_id: DEFINITION_ID,
      idempotency_key: 'idem-key-42'
    )

    assert_equal FI_1, instance.id
    assert_equal 'design', instance.origin
    post_req = @transport.requests.find do |r|
      r['method'] == 'POST' && r['path'] == "/projects/#{PROJECT_ID}/furniture-instances"
    end
    refute_nil post_req
    assert_equal({ 'furniture_definition_id' => DEFINITION_ID }, post_req['body'])
    assert_equal 'idem-key-42', post_req['headers']['Idempotency-Key']
  end

  def test_create_and_place_flow_creates_backend_instance_first_and_places_top_level
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))

    result = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: { 'widthMm' => 800, 'shelfCount' => 2 },
      material_choices: { 'carcase' => 'mat-white' },
      idempotency_key: 'idem-create-1'
    )

    assert result['ok'], "expected ok, got #{result}"
    assert_equal 'pending_position', result['code']
    assert_equal FI_1, result['instanceId']

    # Server instance was created via POST with idempotency key
    post_req = @transport.requests.find do |r|
      r['method'] == 'POST' && r['path'] == "/projects/#{PROJECT_ID}/furniture-instances"
    end
    refute_nil post_req
    assert_equal 'idem-create-1', post_req['headers']['Idempotency-Key']

    # Local placement stamped THAT SAME backend ID
    furniture = top_level_furniture(@model)
    assert_equal 1, furniture.length
    root = furniture.first
    metadata = MS.new(@model).read(root)
    assert_equal FI_1, metadata['identity']['furnitureInstanceId']
    assert_equal 800, metadata['intent']['parameters']['widthMm']
    assert_equal 2, metadata['intent']['parameters']['shelfCount']
    assert_equal({ 'carcase' => 'mat-white' }, metadata['intent']['materialChoices'])
  end

  def test_create_and_place_backend_failure_aborts_loudly_without_local_entity
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 400,
                       { 'error' => { 'message' => 'catálogo inválido' } })

    result = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: {},
      idempotency_key: 'idem-fail'
    )

    refute result['ok']
    assert_equal 'service_error', result['code']
    assert_includes result['reason'], 'catálogo inválido'
    assert_empty top_level_furniture(@model)
  end

  def test_create_and_place_local_failure_keeps_backend_id_in_project_and_fails_loud
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))

    failing_builder = Object.new
    def failing_builder.place_existing_furniture(*_args, **_kwargs)
      { 'success' => false, 'error' => 'simulated local mesh error' }
    end

    placer = PF::Placer.new(
      model_provider: -> { @model },
      binding_store_factory: -> { MB::Store.new(@model) },
      model_binding_service: MB::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      service: PF::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      metadata_store_factory: ->(_m) { MS.new(@model) },
      catalog_provider: @catalog,
      furniture_builder_factory: ->(_m) { failing_builder },
      logger: NullLogger.new
    )

    result = placer.create_and_place(
      definition_id: DEFINITION_ID,
      idempotency_key: 'idem-local-fail'
    )

    refute result['ok']
    assert_equal 'created_pending', result['code']
    assert_equal FI_1, result['instanceId']
    assert_includes result['reason'], 'simulated local mesh error'
    # Critical invariant: NO DELETE or rollback request sent to backend
    delete_reqs = @transport.requests.select { |r| r['method'] == 'DELETE' }
    assert_empty delete_reqs
  end

  def test_cancel_placement_after_create_cleans_local_root_and_keeps_instance_in_project
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))

    result = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      idempotency_key: 'idem-cancel-1'
    )
    assert result['ok']
    assert_equal 1, top_level_furniture(@model).length

    cancel_res = @placer.cancel_placement(FI_1)
    assert cancel_res['ok']
    assert_equal 'cancelled', cancel_res['code']
    assert_empty top_level_furniture(@model)

    # Invariant: backend instance remains untouched (no DELETE)
    delete_reqs = @transport.requests.select { |r| r['method'] == 'DELETE' }
    assert_empty delete_reqs
  end

  def test_confirm_placement_after_create_merges_working_copy_with_parameters_and_materials
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))
    stub_project_furniture([instance_body(FI_1, 'design')])
    stub_working_copy(working_copy_body([]))

    create_res = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: { 'widthMm' => 900, 'shelfCount' => 3 },
      material_choices: { 'doors' => 'mat-oak' },
      idempotency_key: 'idem-confirm-1'
    )
    assert create_res['ok']

    confirm_res = @placer.confirm_placement(FI_1)
    assert confirm_res['ok']
    assert_equal 'placed', confirm_res['code']

    put_req = @transport.requests.find { |r| r['method'] == 'PUT' && r['path'] == "/designs/#{DESIGN_ID}/working-copy" }
    refute_nil put_req
    items = put_req['body']['items']
    assert_equal 1, items.length
    item = items.first
    assert_equal FI_1, item['furniture_instance_id']
    assert_equal 900, item['parameters']['widthMm']
    assert_equal 3, item['parameters']['shelfCount']
    assert_equal({ 'doors' => 'mat-oak' }, item['material_choices'])
  end

  def test_create_and_place_retry_uses_same_key_and_returns_same_instance
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))

    res1 = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      idempotency_key: 'idem-stable-key-1'
    )
    assert res1['ok']
    assert_equal FI_1, res1['instanceId']

    post_reqs = @transport.requests.select do |r|
      r['method'] == 'POST' && r['path'] == "/projects/#{PROJECT_ID}/furniture-instances"
    end
    assert_equal 1, post_reqs.length
    assert_equal 'idem-stable-key-1', post_reqs.first['headers']['Idempotency-Key']

    # Retry of the same logical intent with the same key
    res2 = @placer.create_and_place(
      definition_id: DEFINITION_ID,
      idempotency_key: 'idem-stable-key-1'
    )
    assert res2['ok']
    assert_equal FI_1, res2['instanceId']
    assert_equal 1, top_level_furniture(@model).length
  end

  def test_create_and_place_local_failure_returns_created_pending_without_deleting_identity
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))

    failing_builder = Object.new
    def failing_builder.place_existing_furniture(*_args, **_kwargs)
      { 'success' => false, 'error' => 'simulated mesh generation error' }
    end

    placer = PF::Placer.new(
      model_provider: -> { @model },
      binding_store_factory: -> { MB::Store.new(@model) },
      model_binding_service: MB::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      service: PF::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      metadata_store_factory: ->(_m) { MS.new(@model) },
      catalog_provider: @catalog,
      furniture_builder_factory: ->(_m) { failing_builder },
      logger: NullLogger.new
    )

    result = placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: { 'widthMm' => 650 },
      material_choices: { 'carcase' => 'Oak' },
      idempotency_key: 'idem-fail-1'
    )

    refute result['ok']
    assert_equal 'created_pending', result['code']
    assert_equal FI_1, result['instanceId']
    assert_includes result['reason'], 'falló su inserción local'
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('DELETE', %r{/furniture-instances})
  end

  def test_recovery_placement_reuses_selected_parameters_and_materials
    write_binding(@model)
    stub_binding_validation(base: REVISION_R1)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/furniture-instances", 201,
                       instance_body(FI_1, 'design'))
    stub_project_furniture([instance_body(FI_1, 'design')])
    stub_working_copy(working_copy_body([]))

    call_count = 0
    builder = FBUILDER.new(metadata_store: MS.new(@model))
    flaky_builder = Object.new
    flaky_builder.define_singleton_method(:place_existing_furniture) do |model, **kwargs|
      call_count += 1
      if call_count == 1
        { 'success' => false, 'error' => 'first attempt failed' }
      else
        builder.place_existing_furniture(model, **kwargs)
      end
    end

    placer = PF::Placer.new(
      model_provider: -> { @model },
      binding_store_factory: -> { MB::Store.new(@model) },
      model_binding_service: MB::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      service: PF::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      metadata_store_factory: ->(_m) { MS.new(@model) },
      catalog_provider: @catalog,
      furniture_builder_factory: ->(_m) { flaky_builder },
      logger: NullLogger.new
    )

    res1 = placer.create_and_place(
      definition_id: DEFINITION_ID,
      parameters: { 'widthMm' => 650, 'shelfCount' => 3 },
      material_choices: { 'carcase' => 'Oak' },
      idempotency_key: 'idem-rec-1'
    )
    refute res1['ok']
    assert_equal 'created_pending', res1['code']

    res2 = placer.place(FI_1)
    assert res2['ok']
    assert_equal 'pending_position', res2['code']

    entity = top_level_furniture(@model).first
    metadata = MS.new(@model).read(entity)
    assert_equal 650, metadata['intent']['parameters']['widthMm'], 'width must be 650, not default'
    assert_equal 3, metadata['intent']['parameters']['shelfCount']
    assert_equal({ 'carcase' => 'Oak' }, metadata['intent']['materialChoices'])

    confirm_res = placer.confirm_placement(FI_1)
    assert confirm_res['ok']

    put_req = @transport.requests_for('PUT', %r{/working-copy}).first
    refute_nil put_req
    item = put_req['body']['items'].first
    assert_equal FI_1, item['furniture_instance_id']
    assert_equal 650, item['parameters']['widthMm']
    assert_equal 3, item['parameters']['shelfCount']
    assert_equal({ 'carcase' => 'Oak' }, item['material_choices'])
    assert_nil placer.intent_store.fetch(FI_1)
  end

  def test_restore_recreates_exact_working_copy_root_without_business_or_working_copy_writes
    item = restore_item(
      parameters: { 'widthMm' => 777, 'shelfCount' => 3 },
      choices: { 'FRENTE' => 'mat-roble', 'INTERIOR' => 'mat-blanco' },
      translation: [1250.0, -250.0, 80.0], rotation: [0.0, 0.0, 90.0]
    )
    stub_working_copy(working_copy_body([item]))
    actions_before = SketchupStub.send_actions.length
    operations_before = @model.operations.length

    result = @placer.restore(FI_1)

    assert result['ok'], result.inspect
    assert_equal 'present_synced', result['code']
    assert_equal true, result['restored']
    assert_equal 1, top_level_furniture(@model).length
    root = top_level_furniture(@model).first
    metadata = MS.new(@model).read(root)
    assert_equal FI_1, metadata.dig('identity', 'furnitureInstanceId')
    assert_equal PROJECT_ID, metadata.dig('identity', 'projectId')
    assert_equal DESIGN_ID, metadata.dig('identity', 'designId')
    assert_equal item['parameters'], metadata.dig('intent', 'parameters')
    assert_equal item['material_choices'], metadata.dig('intent', 'materialChoices')
    assert_equal item['transform'], PF::TransformContract.from_host(root.transformation)
    assert_equal actions_before, SketchupStub.send_actions.length, 'restore must not activate the Move tool'
    assert_equal [[:start, 'Restaurar Mueble del Proyecto Gabinete Base 600', true], :commit],
                 @model.operations.drop(operations_before)
    assert_empty @transport.requests_for('POST', %r{/furniture-instances})
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  # #1863 — a furniture edited inside comes back as it was left.
  EDITED_WIRE = {
    'components' => { 'st-frentes' => [{ 'component_instance_id' => 'st-frentes-copy-1',
                                         'position_mm' => [nil, nil, 333.0] }] }
  }.freeze
  EDITED_LOCAL = {
    'components' => { 'st-frentes' => [{ 'componentInstanceId' => 'st-frentes-copy-1',
                                         'positionMm' => [nil, nil, 333.0] }] },
    'hardware' => {}
  }.freeze

  # The server draws the occurrences the request states.
  def answer_authoring!
    submitted = []
    result = Struct.new(:layout)
    @catalog.define_singleton_method(:resolve_authoring) do |request|
      furniture = request['furniture']
      submitted << furniture
      body = layout_body(furniture['materialChoices'])
      body['components'].each do |board|
        stated = furniture['components'].find { |entry| entry['componentInstanceId'] == board['componentInstanceId'] }
        position = stated&.dig('transform', 'translationMm')
        board['localTransform']['translationMm'] = position if position
      end
      result.new(LIB::LayoutContract.parse!(body))
    end
    submitted
  end

  def front_z(root)
    front = root.definition.entities.to_a.find { |child| MS.new(@model).read(child).to_s.include?('st-frentes-copy-1') }
    (front.transformation.origin.z * 25.4).round
  end

  def test_restore_draws_and_keeps_the_inner_edits
    submitted = answer_authoring!
    stub_working_copy(working_copy_body([restore_item.merge('inner_edits' => EDITED_WIRE)]))

    result = @placer.restore(FI_1)

    assert result['ok'], result.inspect
    assert_equal [FI_1, DESIGN_ID], submitted.last.values_at('furnitureInstanceId', 'designId')
    root = top_level_furniture(@model).first
    assert_equal 333, front_z(root)
    assert_equal EDITED_LOCAL, MS.new(@model).read(root)['authoringEdits']
    assert_equal false, @placer.restore(FI_1)['restored'], 'the root is recognised as the exact one'
  end

  def test_an_edited_unit_is_never_drawn_plain
    stub_working_copy(working_copy_body([restore_item.merge('inner_edits' => EDITED_WIRE)]))

    result = @placer.restore(FI_1)

    refute result['ok']
    assert_includes result['reason'], 'piezas editadas'
    assert_empty top_level_furniture(@model)
  end

  def test_a_unit_placed_again_recovers_its_inner_edits_and_sends_them
    answer_authoring!
    stub_unplaced_unit(authoring: { 'parameters' => { 'widthMm' => 650 }, 'inner_edits' => EDITED_WIRE })
    @transport.respond(:put, "/designs/#{DESIGN_ID}/working-copy", 200, working_copy_body([]))
    preview = @placer.prepare_placement_preview(FI_1)

    result = @placer.place(FI_1, transformation: accepted_preview_transform,
                                 expected_layout_signature: preview['layout_signature'])

    assert result['ok'], result.inspect
    assert_equal 333, front_z(top_level_furniture(@model).first)
    @placer.confirm_placement(FI_1)
    sent = @transport.requests_for('PUT', %r{/working-copy}).last['body']['items'].first
    assert_equal EDITED_WIRE, sent['inner_edits']
  end

  def test_restore_accepts_equivalent_positive_and_negative_gimbal_pitch
    scenarios = [
      { rotation: [15.0, 90.0, 35.0], canonical: [-20.0, 90.0, 0.0] },
      { rotation: [15.0, -90.0, 35.0], canonical: [50.0, -90.0, 0.0] }
    ]

    scenarios.each do |scenario|
      @model = PlacerModel.new
      write_binding(@model)
      stub_binding_validation(base: REVISION_R1)
      stub_project_furniture(list_body)
      item = restore_item(rotation: scenario[:rotation])
      stub_working_copy(working_copy_body([item]))
      @placer = build_placer

      result = @placer.restore(FI_1)

      assert result['ok'], "#{scenario[:rotation].inspect}: #{result.inspect}"
      restored = PF::TransformContract.from_host(top_level_furniture(@model).first.transformation)
      assert_equal scenario[:canonical], restored['rotation_deg']
      assert PF::TransformContract.equivalent?(item['transform'], restored)
      assert_empty @transport.requests_for('POST', %r{/furniture-instances})
      assert_empty @transport.requests_for('PUT', %r{/working-copy})
    end
  end

  def test_restore_accepts_near_gimbal_pitch_without_information_losing_roundtrip
    [89.998, 89.999, -89.998, -89.999].each do |pitch|
      @model = PlacerModel.new
      write_binding(@model)
      stub_binding_validation(base: REVISION_R1)
      stub_project_furniture(list_body)
      item = restore_item(rotation: [15.0, pitch, 35.0])
      stub_working_copy(working_copy_body([item]))
      @placer = build_placer

      result = @placer.restore(FI_1)

      assert result['ok'], "pitch #{pitch}: #{result.inspect}"
      root = top_level_furniture(@model).first
      assert PF::TransformContract.equivalent_to_host?(item['transform'], root.transformation)
      assert_in_delta pitch, PF::TransformContract.from_host(root.transformation)['rotation_deg'][1], 0.001
      assert_empty @transport.requests_for('POST', %r{/furniture-instances})
      assert_empty @transport.requests_for('PUT', %r{/working-copy})
    end
  end

  def test_restore_retry_with_exact_root_is_an_idempotent_noop
    item = restore_item
    stub_working_copy(working_copy_body([item]))
    first = @placer.restore(FI_1)
    second = @placer.restore(FI_1)

    assert first['ok'], first.inspect
    assert second['ok'], second.inspect
    assert_equal false, second['restored']
    assert_equal 1, top_level_furniture(@model).length
    assert_empty @transport.requests_for('POST', %r{/furniture-instances})
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_individual_restore_succeeds_while_another_unit_remains_missing
    stub_project_furniture([instance_body(FI_1, 'design'), instance_body(FI_2, 'design')])
    second = restore_item
    second['furniture_instance_id'] = FI_2
    stub_working_copy(working_copy_body([restore_item, second]))

    result = @placer.restore(FI_1)

    assert result['ok'], result.inspect
    panel = @placer.panel
    states = panel['items'].to_h { |row| [row['id'], row['reconciliationState']] }
    assert_equal 'present_synced', states[FI_1]
    assert_equal 'missing_local', states[FI_2]
  end

  # ---------------------------------------------------------------------
  # #1189 — Diario de posiciones durable: "↶ Restaurar posición" survives
  # the design-sync drop. The journal is recovery metadata ONLY: a live
  # working item always wins (WC > journal), the restore never writes the
  # Working Copy, never creates identity, and a restored unit lands
  # pending_confirmation for the existing "Reintentar sincronización" flow.
  # ---------------------------------------------------------------------

  def stub_unplaced_unit(authoring: {})
    instance = instance_body(FI_1, 'design')
    instance['authoring_snapshot'] = authoring unless authoring.empty?
    stub_project_furniture([instance])
    stub_working_copy(working_copy_body([]))
  end

  def test_unplaced_unit_with_journal_entry_restores_exact_recorded_transform
    item = restore_item(parameters: { 'widthMm' => 777, 'shelfCount' => 3 },
                        choices: { 'FRENTE' => 'mat-roble' },
                        translation: [1250.0, -250.0, 80.0], rotation: [0.0, 0.0, 90.0])
    stub_unplaced_unit(authoring: { 'parameters' => item['parameters'],
                                    'material_choices' => item['material_choices'] })
    PJ::Store.new.record(@model, FI_1, item['transform'])
    operations_before = @model.operations.length

    result = @placer.restore(FI_1)

    assert result['ok'], result.inspect
    assert_equal 'pending_confirmation', result['code']
    assert_equal true, result['restored']
    assert_equal 1, top_level_furniture(@model).length
    root = top_level_furniture(@model).first
    metadata = MS.new(@model).read(root)
    assert_equal FI_1, metadata.dig('identity', 'furnitureInstanceId')
    assert_equal PROJECT_ID, metadata.dig('identity', 'projectId')
    assert_equal DESIGN_ID, metadata.dig('identity', 'designId')
    assert_equal item['parameters'], metadata.dig('intent', 'parameters')
    assert_equal item['material_choices'], metadata.dig('intent', 'materialChoices')
    assert_equal item['transform'], PF::TransformContract.from_host(root.transformation)
    assert_empty @transport.requests_for('POST', %r{/furniture-instances}),
                 'the journal restore never creates identity'
    assert_empty @transport.requests_for('PUT', %r{/working-copy}),
                 'the journal restore never writes the working copy'
    assert_equal [[:start, 'Restaurar Mueble del Proyecto Gabinete Base 600', true], :commit],
                 @model.operations.drop(operations_before)
  end

  def test_journal_restored_unit_lands_pending_confirmation_and_converges_by_retry
    item = restore_item(translation: [1250.0, -250.0, 80.0], rotation: [0.0, 0.0, 90.0])
    stub_unplaced_unit(authoring: { 'parameters' => item['parameters'],
                                    'material_choices' => item['material_choices'] })
    PJ::Store.new.record(@model, FI_1, item['transform'])

    restored = @placer.restore(FI_1)
    assert restored['ok'], restored.inspect

    row = @placer.panel['items'].find { |candidate| candidate['id'] == FI_1 }
    assert_equal 'pending_confirmation', row['reconciliationState'],
                 'the restored unit awaits the existing retry flow, never a silent sync'

    confirmed = @placer.confirm_placement(FI_1)
    assert confirmed['ok'], confirmed.inspect
    put = @transport.requests_for('PUT', %r{/working-copy}).first
    refute_nil put
    synced = put['body']['items'].find { |candidate| candidate['furniture_instance_id'] == FI_1 }
    assert_equal item['transform'], synced['transform'],
                 'the converging PUT carries exactly the recorded transform'
  end

  def test_unplaced_unit_without_journal_entry_fails_closed_before_insertion
    stub_unplaced_unit

    result = @placer.restore(FI_1)

    refute result['ok']
    assert_equal 'no_recorded_position', result['code']
    assert_equal FI_1, result['instanceId']
    assert_empty top_level_furniture(@model)
    assert_empty @transport.requests_for('POST', %r{/furniture-instances})
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_journal_restore_fails_closed_on_corrupt_entry
    stub_unplaced_unit
    @model.set_attribute(PJ::DICTIONARY, PJ::JOURNAL_KEY,
                         JSON.generate('schemaVersion' => 1,
                                       'entries' => { FI_1 => { 'translation_mm' => 'garbage' } }))

    result = @placer.restore(FI_1)

    assert_equal 'no_recorded_position', result['code'],
                 'a guessed placement must never come from a corrupt entry'
    assert_empty top_level_furniture(@model)
  end

  def test_restore_prefers_the_live_working_copy_item_over_the_journal
    wc_transform = { 'translation_mm' => [100.0, 200.0, 0.0], 'rotation_deg' => [0.0, 0.0, 0.0] }
    stub_working_copy(working_copy_body([restore_item(translation: wc_transform['translation_mm'])]))
    PJ::Store.new.record(@model, FI_1,
                         'translation_mm' => [1250.0, -250.0, 80.0], 'rotation_deg' => [0.0, 0.0, 90.0])

    result = @placer.restore(FI_1)

    assert result['ok'], result.inspect
    assert_equal 'present_synced', result['code']
    root = top_level_furniture(@model).first
    assert_equal wc_transform, PF::TransformContract.from_host(root.transformation),
                 'a live working item is the authority; the journal never competes with it'
  end

  def test_terminal_unit_never_offers_journal_restore
    stub_project_furniture([instance_body(FI_1, 'design', lifecycle: 'removed')])
    stub_working_copy(working_copy_body([]))
    PJ::Store.new.record(@model, FI_1, restore_item['transform'])

    result = @placer.restore(FI_1)

    assert_equal 'terminal', result['code']
    assert_empty top_level_furniture(@model)
  end

  def test_confirm_placement_records_the_journal_entry
    result = @placer.place(FI_1)
    assert result['ok'], result.inspect
    confirmed = @placer.confirm_placement(FI_1)
    assert confirmed['ok'], confirmed.inspect

    put = @transport.requests_for('PUT', %r{/working-copy}).first
    synced = put['body']['items'].find { |candidate| candidate['furniture_instance_id'] == FI_1 }
    entry = PJ::Store.new.entry(@model, FI_1)
    refute_nil entry, 'a confirmed placement must leave a durable recovery record'
    assert_equal synced['transform'], entry.slice('translation_mm', 'rotation_deg')
  end

  def test_remove_forgets_the_journal_entry
    PJ::Store.new.record(@model, FI_1, restore_item['transform'])
    stub_remove_success

    result = @placer.remove(FI_1)

    assert result['ok'], result.inspect
    refute PJ::Store.new.recorded?(@model, FI_1),
           'a terminal unit must leave no dead recovery promise in the file'
  end

  def test_panel_exposes_has_recorded_position_only_for_unplaced_rows_with_entry
    item = restore_item
    stub_project_furniture([instance_body(FI_1, 'design'), instance_body(FI_2, 'design')])
    stub_working_copy(working_copy_body([item]))
    PJ::Store.new.record(@model, FI_1, item['transform'])
    PJ::Store.new.record(@model, FI_2, item['transform'])

    rows = @placer.panel['items'].to_h { |row| [row['id'], row] }

    # FI_1 is missing_local with a live working item: the WC owns the
    # position and the journal is not consulted, entry notwithstanding.
    assert_equal 'missing_local', rows[FI_1]['reconciliationState']
    assert_equal false, rows[FI_1]['hasRecordedPosition']
    # FI_2 is unplaced with a journal entry: the honest recovery offer.
    assert_equal 'unplaced', rows[FI_2]['reconciliationState']
    assert_equal true, rows[FI_2]['hasRecordedPosition']

    # After the sync drop, FI_1's entry surfaces exactly for the unplaced row.
    stub_working_copy(working_copy_body([]))
    rows = @placer.panel['items'].to_h { |row| [row['id'], row] }
    assert_equal 'unplaced', rows[FI_1]['reconciliationState']
    assert_equal true, rows[FI_1]['hasRecordedPosition']

    # A forgotten entry (terminal remove) degrades to "Colocar" only.
    PJ::Store.new.forget(@model, FI_2)
    rows = @placer.panel['items'].to_h { |row| [row['id'], row] }
    assert_equal false, rows[FI_2]['hasRecordedPosition']
  end

  def test_restore_fails_closed_before_insertion_for_terminal_missing_definition_and_bad_transform
    stub_project_furniture([instance_body(FI_1, 'design', lifecycle: 'removed')])
    stub_working_copy(working_copy_body([restore_item]))
    assert_equal 'terminal', @placer.restore(FI_1)['code']
    assert_empty top_level_furniture(@model)

    stub_project_furniture([instance_body(FI_1, 'design', definition_id: DEFINITION_ID_2)])
    stub_working_copy(working_copy_body([restore_item(definition_id: DEFINITION_ID_2)]))
    blocked = @placer.restore(FI_1)
    assert_equal 'recovery_blocked', blocked['code']
    assert_equal FI_1, blocked['instanceId']
    assert_empty top_level_furniture(@model)

    stub_project_furniture([instance_body(FI_1, 'design')])
    invalid = restore_item
    invalid['transform'] = { 'translation_mm' => [0, 0, 0] }
    stub_working_copy(working_copy_body([invalid]))
    assert_equal 'invalid_transform', @placer.restore(FI_1)['code']
    assert_empty top_level_furniture(@model)
  end

  def test_restore_rolls_back_only_new_root_when_binding_drifts_after_insert
    item = restore_item
    stub_working_copy(working_copy_body([item]))
    real_builder = FBUILDER.new(metadata_store: MS.new(@model))
    drift_builder = Object.new
    drift_builder.define_singleton_method(:place_existing_furniture) do |model, **kwargs|
      result = real_builder.place_existing_furniture(model, **kwargs)
      drifted = MB::Binding.new(
        project_id: PROJECT_ID, design_id: DESIGN_ID, base_revision_id: REVISION_R2
      )
      model.set_attribute(MB::DICTIONARY, MB::BINDING_KEY, JSON.generate(drifted.to_h))
      result
    end
    placer = build_placer_with_builder(drift_builder)
    operations_before = @model.operations.length

    result = placer.restore(FI_1)

    refute result['ok']
    assert_equal 'binding_changed', result['code']
    assert_empty top_level_furniture(@model)
    restore_operations = @model.operations.drop(operations_before)
    start_count = restore_operations.count { |entry| entry.is_a?(Array) && entry.first == :start }
    assert_equal 1, start_count
    assert_equal 0, restore_operations.count(:commit)
    assert_equal 1, restore_operations.count(:abort)
    Sketchup.send_action('editUndo:')
    assert_empty top_level_furniture(@model), 'Undo must not resurrect a restore that never committed'
    assert_empty @transport.requests_for('PUT', %r{/working-copy})
  end

  def test_restore_rolls_back_new_root_when_working_copy_or_lifecycle_drifts_after_insert
    scenarios = {
      working_copy: lambda {
        changed = restore_item(parameters: { 'widthMm' => 901 })
        stub_working_copy(working_copy_body([changed]))
      },
      lifecycle: lambda {
        stub_project_furniture([instance_body(FI_1, 'design', lifecycle: 'removed')])
      }
    }

    scenarios.each do |name, mutation|
      @model = PlacerModel.new
      write_binding(@model)
      stub_binding_validation(base: REVISION_R1)
      stub_project_furniture([instance_body(FI_1, 'design')])
      stub_working_copy(working_copy_body([restore_item]))
      builder = mutating_builder(&mutation)

      result = build_placer_with_builder(builder).restore(FI_1)

      refute result['ok'], name
      assert_empty top_level_furniture(@model), name
      assert_empty @transport.requests_for('PUT', %r{/working-copy}), name
    end
  end

  def test_restore_rolls_back_new_root_when_active_model_object_changes_after_insert
    stub_working_copy(working_copy_body([restore_item]))
    original = @model
    builder = mutating_builder { SketchupStub.active_model = PlacerModel.new }
    placer = build_placer_with_builder(builder, model_provider: -> { SketchupStub.active_model })
    SketchupStub.active_model = original

    result = placer.restore(FI_1)

    refute result['ok']
    assert_equal 'context_changed', result['code']
    assert_empty top_level_furniture(original)
  ensure
    SketchupStub.active_model = @model
  end

  def test_restore_ruby_guard_keeps_same_model_identity_claimed_across_binding_change
    item = restore_item
    stub_working_copy(working_copy_body([item]))
    delegate = PF::Service.new(transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new)
    entered = Queue.new
    release = Queue.new
    blocking = Object.new
    blocking.define_singleton_method(:list_project_furniture) do |project_id|
      unless instance_variable_defined?(:@blocked)
        @blocked = true
        entered << true
        release.pop
      end
      delegate.list_project_furniture(project_id)
    end
    blocking.define_singleton_method(:get_working_copy) { |design_id| delegate.get_working_copy(design_id) }
    reconciliation = PF::HostReconciliation.new(
      model_provider: -> { @model }, binding_store_factory: -> { MB::Store.new(@model) },
      service: blocking, metadata_store_factory: ->(_m) { MS.new(@model) }, logger: NullLogger.new
    )
    restorer = PF::Restorer.new(
      model_provider: -> { @model }, binding_store_factory: -> { MB::Store.new(@model) },
      model_binding_service: MB::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ), service: blocking, metadata_store_factory: ->(_m) { MS.new(@model) },
      catalog_provider: @catalog,
      furniture_builder_factory: ->(model) { FBUILDER.new(metadata_store: MS.new(model)) },
      host_reconciliation: reconciliation, logger: NullLogger.new
    )
    first = Thread.new { restorer.restore(FI_1) }
    entered.pop
    MB::Store.new(@model).write!(
      MB::Binding.new(project_id: PROJECT_ID, design_id: DESIGN_ID, base_revision_id: REVISION_R2)
    )

    second = restorer.restore(FI_1)
    assert_equal 'action_in_progress', second['code']
    release << true
    first_result = first.value
    refute first_result['ok']
    assert_equal 'binding_changed', first_result['code']
    assert_empty top_level_furniture(@model)
  end

  # #1252: the consumed hardware option groups projection is the ONLY
  # authority of the "Herrajes del diseño" card. The parser keeps the
  # fields the card renders and rejects unknown scopes / empty codes
  # fail-closed; chosen_hardware_id absent stays nil (sin elegir), never ''.
  def test_design_hardware_option_groups_parses_fail_closed
    body = {
      'design_id' => DESIGN_ID, 'project_id' => PROJECT_ID,
      'scope' => 'design',
      'groups' => [
        { 'code' => 'BISAGRA', 'name' => 'Bisagras',
          'option_ids' => %w[hw-bisagra-cl hw-bisagra-eco],
          'chosen_hardware_id' => 'hw-bisagra-cl', 'consumed_by' => 2 },
        { 'code' => 'PATAS', 'name' => 'Patas',
          'option_ids' => %w[hw-pata-cil], 'consumed_by' => 1 }
      ]
    }
    parsed = PF::DesignHardwareOptionGroupsContract.parse!(body)
    assert_equal DESIGN_ID, parsed.design_id
    assert_equal 'design', parsed.scope
    assert_equal 2, parsed.groups.length

    bisagra = parsed.groups.first
    assert_equal 'BISAGRA', bisagra.code
    assert_equal %w[hw-bisagra-cl hw-bisagra-eco], bisagra.option_ids
    assert_equal 'hw-bisagra-cl', bisagra.chosen_hardware_id
    assert_equal 2, bisagra.consumed_by
    assert_nil parsed.groups.last.chosen_hardware_id

    bad_shapes = [
      body.merge('scope' => 'catalog'),
      body.merge('design_id' => 'bad'),
      body.merge('groups' => 'nope'),
      body.merge('groups' => [{ 'code' => '', 'name' => 'x', 'option_ids' => [], 'consumed_by' => 0 }]),
      body.merge('groups' => [{ 'code' => 'BISAGRA', 'name' => 'x', 'option_ids' => [''], 'consumed_by' => 0 }]),
      body.merge('groups' => [{ 'code' => 'BISAGRA', 'name' => 'x', 'option_ids' => [], 'consumed_by' => -1 }]),
      body.merge('groups' => [{ 'code' => 'BISAGRA', 'name' => 'x', 'option_ids' => [],
                                'chosen_hardware_id' => '', 'consumed_by' => 0 }])
    ]
    bad_shapes.each do |shape|
      assert_raises(PF::Contract::ContractError) do
        PF::DesignHardwareOptionGroupsContract.parse!(shape)
      end
    end
  end

  # #1580: agregado and accessory (insert) groups ride the same projection
  # with their kind; an insert group names the agregados offering it. A
  # legacy row without kind is hardware; an unknown kind fails closed.
  def test_design_hardware_option_groups_parses_kinds
    body = {
      'design_id' => DESIGN_ID, 'project_id' => PROJECT_ID, 'scope' => 'design',
      'groups' => [
        { 'code' => 'BISAGRA', 'name' => 'Bisagras', 'option_ids' => %w[hw-cl], 'consumed_by' => 1 },
        { 'code' => 'SISTEMA_CAJON', 'name' => 'Sistema de cajón', 'option_ids' => %w[agr-merivo],
          'chosen_hardware_id' => 'agr-merivo', 'consumed_by' => 1, 'kind' => 'agregado' },
        { 'code' => 'GALERIA', 'name' => 'Galería', 'option_ids' => %w[hw-gal], 'consumed_by' => 1,
          'kind' => 'accessory', 'agregado_ids' => %w[agr-merivo] }
      ]
    }
    parsed = PF::DesignHardwareOptionGroupsContract.parse!(body)

    assert_equal %w[hardware agregado accessory], parsed.groups.map(&:kind)
    assert_equal %w[agr-merivo], parsed.groups.last.agregado_ids
    assert_empty parsed.groups.first.agregado_ids

    [{ 'kind' => 'catalog' }, { 'kind' => 'accessory', 'agregado_ids' => [''] },
     { 'kind' => 'accessory', 'agregado_ids' => 'agr-merivo' }].each do |patch|
      bad = body.merge('groups' => [body['groups'].last.merge(patch)])
      assert_raises(PF::Contract::ContractError) { PF::DesignHardwareOptionGroupsContract.parse!(bad) }
    end
  end

  private

  def restore_item(parameters: {}, choices: {}, translation: [0.0, 0.0, 0.0], rotation: [0.0, 0.0, 0.0],
                   definition_id: DEFINITION_ID)
    {
      'furniture_instance_id' => FI_1,
      'furniture_definition_id' => definition_id,
      'definition_version' => 4,
      'parameters' => parameters,
      'material_choices' => choices,
      'transform' => { 'translation_mm' => translation, 'rotation_deg' => rotation },
      'technical_client_locator' => { 'kind' => 'sketchup_persistent_id', 'value' => 'old-root' }
    }
  end

  def build_placer_with_builder(builder, model_provider: -> { @model })
    PF::Placer.new(
      model_provider: model_provider, binding_store_factory: ->(model) { MB::Store.new(model) },
      model_binding_service: MB::Service.new(
        transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      service: PF::Service.new(transport: @transport, auth_provider: FakeAuth.new, logger: NullLogger.new),
      metadata_store_factory: ->(_m) { MS.new(@model) }, catalog_provider: @catalog,
      furniture_builder_factory: ->(_m) { builder }, logger: NullLogger.new
    )
  end

  def mutating_builder(&after_insert)
    real_builder = FBUILDER.new(metadata_store: MS.new(@model))
    wrapper = Object.new
    wrapper.define_singleton_method(:place_existing_furniture) do |model, **kwargs|
      result = real_builder.place_existing_furniture(model, **kwargs)
      after_insert.call
      result
    end
    wrapper
  end

  def create_managed_root(furniture_id, definition_id: DEFINITION_ID,
                          project_id: PROJECT_ID, design_id: DESIGN_ID)
    definition = @model.definitions.add("Managed #{furniture_id}-#{@model.entities.to_a.length}")
    entity = @model.entities.add_instance(definition, Geom::Transformation.new)
    MS.new(@model).write(entity, {
                           'namespace' => 'com.granete.sketchup_extension', 'metadataVersion' => 1,
                           'kind' => 'furnitureInstance',
                           'identity' => { 'instanceRef' => furniture_id, 'furnitureInstanceId' => furniture_id,
                                           'projectId' => project_id, 'designId' => design_id },
                           'intent' => { 'furnitureDefinitionId' => definition_id,
                                         'parameters' => {}, 'materialChoices' => {} }
                         })
    entity
  end

  def build_placer(model: @model, transport: @transport, texture_cache: nil)
    PF::Placer.new(
      model_provider: -> { model },
      binding_store_factory: -> { MB::Store.new(model) },
      model_binding_service: MB::Service.new(
        transport: transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      service: PF::Service.new(
        transport: transport, auth_provider: FakeAuth.new, logger: NullLogger.new
      ),
      metadata_store_factory: ->(_m) { MS.new(model) },
      catalog_provider: @catalog,
      furniture_builder_factory: lambda { |m|
        FBUILDER.new(metadata_store: MS.new(m), texture_cache: texture_cache)
      },
      logger: NullLogger.new
    )
  end

  # Painted state of a placed furniture root's board children: the assigned
  # SketchUp material + the child's persisted metadata, keyed by the resolved
  # material binding role.
  def painted_boards(root)
    store = MS.new(@model)
    root.definition.entities.to_a.filter_map do |child|
      metadata = store.read(child)
      next unless metadata.is_a?(Hash) && metadata.dig('intent', 'materialBindingRole')

      { role: metadata.dig('intent', 'materialBindingRole'),
        material: child.material, metadata: metadata }
    end
  end

  def write_binding(model, base: REVISION_R1)
    MB::Store.new(model).write!(
      MB::Binding.new(
        project_id: PROJECT_ID, design_id: DESIGN_ID, base_revision_id: base
      )
    )
  end

  def stub_binding_validation(base: REVISION_R1, can_edit_working_copy: true)
    @transport.respond(:post, "/projects/#{PROJECT_ID}/designs/#{DESIGN_ID}/binding:validate", 200,
                       {
                         'state' => 'valid',
                         'schema_version' => 1,
                         'organization' => { 'id' => '10000000-0000-0000-0000-00000000000a',
                                             'name' => 'Carpintería García' },
                         'project' => { 'id' => PROJECT_ID, 'name' => 'Cocina García' },
                         'design' => { 'id' => DESIGN_ID, 'name' => 'Cocina principal', 'status' => 'active' },
                         'working_copy' => { 'base_revision_id' => base, 'base_revision_number' => 1 },
                         'capabilities' => { 'can_edit_working_copy' => can_edit_working_copy,
                                             'can_publish_revision' => can_edit_working_copy,
                                             'can_create_initial_quote' => true }
                       })
    @transport.respond(:post, "/designs/#{DESIGN_ID}/effective-materials", 200, lambda { |req|
      choices = req.dig('body', 'materialChoices') || {}
      modes = {}
      choices.each_key { |k| modes[k] = 'override' }
      {
        'furnitureDefinitionId' => req.dig('body', 'furnitureDefinitionId') || DEFINITION_ID,
        'materialChoices' => choices,
        'materialChoiceModes' => modes
      }
    })
  end

  def stub_project_furniture(body)
    @transport.respond(:get, "/projects/#{PROJECT_ID}/furniture-instances", 200, body)
  end

  def stub_working_copy(body)
    @transport.respond(:get, "/designs/#{DESIGN_ID}/working-copy", 200, body)
    @transport.respond(:put, "/designs/#{DESIGN_ID}/working-copy", 200,
                       { 'design_id' => DESIGN_ID, 'project_id' => PROJECT_ID,
                         'base_revision_id' => REVISION_R1,
                         'updated_at' => '2026-09-03T00:01:00Z', 'items' => [] })
  end

  def working_copy_body(items)
    { 'design_id' => DESIGN_ID, 'project_id' => PROJECT_ID,
      'base_revision_id' => REVISION_R1, 'source_type' => 'manual',
      'updated_at' => '2026-09-03T00:00:00Z', 'items' => items }
  end

  def instance_body(id, origin, lifecycle: 'active', display_name: nil, display_dims: nil,
                    display_choices: nil, definition_id: DEFINITION_ID)
    entry = {
      'id' => id, 'project_id' => PROJECT_ID, 'furniture_definition_id' => definition_id,
      'origin' => origin, 'lifecycle_status' => lifecycle, 'version' => 1,
      'created_at' => '2026-09-01T00:00:00Z', 'updated_at' => '2026-09-01T00:00:00Z'
    }
    display = {}
    display['name'] = display_name if display_name
    display['dimensions_mm'] = if display_dims
                                 { 'width' => display_dims[0], 'height' => display_dims[1],
                                   'depth' => display_dims[2] }
                               else
                                 { 'width' => 600, 'height' => 720, 'depth' => 560 }
                               end
    display['material_choices'] = display_choices if display_choices
    entry['display'] = display
    entry
  end

  # ---------------------------------------------------------------------
  # #1177 — Quitar del proyecto: the terminal :remove lifecycle command.
  # Order is server → working copy → host; partial outcomes are honest
  # flags, never false success; the If-Match version comes from the FRESH
  # authority read, never from the possibly-stale panel row.
  # ---------------------------------------------------------------------

  def wc_item(id)
    { 'furniture_instance_id' => id, 'parameters' => {}, 'material_choices' => {},
      'transform' => { 'translation_mm' => [0.0, 0.0, 0.0], 'rotation_deg' => [0.0, 0.0, 0.0] } }
  end

  def stub_remove_success(version: 1, lifecycle: 'active')
    stub_project_furniture([instance_body(FI_1, 'quote', lifecycle: lifecycle).merge('version' => version)])
    stub_working_copy(working_copy_body([]))
    @transport.respond(:post, "/furniture-instances/#{FI_1}:remove", 200,
                       instance_body(FI_1, 'quote', lifecycle: 'removed').merge('version' => version + 1))
  end

  def test_remove_sends_the_fresh_authority_version_as_strong_if_match
    stub_remove_success(version: 3)

    result = @placer.remove(FI_1)

    assert result['ok'], result.inspect
    assert_equal 'removed', result['code']
    request = @transport.requests_for('POST', %r{/furniture-instances/#{FI_1}:remove}).first
    assert_equal '"v3"', request['headers']['If-Match'],
                 'the If-Match version comes from the authority read, not the panel row'
    assert_match(/\A[A-Za-z0-9._:-]{16,128}\z/, request['headers']['Idempotency-Key'],
                 'the route RequireIdempotency gate demands a 16-128 char key')
  end

  def test_remove_parses_the_removed_instance_back
    stub_remove_success

    result = @placer.remove(FI_1)

    assert result['ok']
    assert_equal false, result['designPending']
    assert_equal false, result['localErased']
    assert_equal false, result['localPending']
  end

  def test_remove_refuses_a_terminal_unit_without_calling_the_backend
    stub_project_furniture([instance_body(FI_1, 'quote', lifecycle: 'removed')])
    stub_working_copy(working_copy_body([]))

    result = @placer.remove(FI_1)

    refute result['ok']
    assert_equal 'terminal', result['code']
    assert_empty @transport.requests_for('POST', /:remove/),
                 'an already-terminal identity is never removed twice'
  end

  def test_remove_refuses_a_unit_outside_the_connected_project
    stub_project_furniture([instance_body(FI_2, 'quote')])
    stub_working_copy(working_copy_body([]))

    result = @placer.remove(FI_1)

    refute result['ok']
    assert_equal 'not_found', result['code']
    assert_empty @transport.requests_for('POST', /:remove/)
  end

  def test_remove_surfaces_the_typed_conflict_for_a_concurrent_transition
    stub_project_furniture([instance_body(FI_1, 'quote').merge('version' => 3)])
    stub_working_copy(working_copy_body([]))
    @transport.respond(:post, "/furniture-instances/#{FI_1}:remove", 409,
                       { 'error' => { 'code' => 'VERSION_CONFLICT', 'message' => 'El mueble cambió' } })

    result = @placer.remove(FI_1)

    refute result['ok']
    assert_equal 'conflict', result['code']
    assert_match(/intentá de nuevo/, result['reason'])
  end

  def test_remove_drops_only_the_removed_working_copy_item
    stub_project_furniture([instance_body(FI_1, 'quote')])
    stub_working_copy(working_copy_body([wc_item(FI_1), wc_item(FI_2)]))
    @transport.respond(:post, "/furniture-instances/#{FI_1}:remove", 200,
                       instance_body(FI_1, 'quote', lifecycle: 'removed').merge('version' => 2))

    result = @placer.remove(FI_1)

    assert result['ok']
    assert_equal false, result['designPending']
    put_requests = @transport.requests_for('PUT', %r{/designs/#{DESIGN_ID}/working-copy})
    assert_equal 1, put_requests.length, 'a leftover item converges through exactly one safe write'
    sent_ids = put_requests.first['body']['items'].map { |item| item['furniture_instance_id'] }
    refute_includes sent_ids, FI_1
    assert_includes sent_ids, FI_2, 'other working items travel verbatim'
    assert_equal '2026-09-03T00:00:00Z', put_requests.first['body']['expected_working_version']
  end

  def test_remove_keeps_success_with_design_pending_when_the_working_copy_conflicts
    # The GET always answers the item back, so SafeWrite's conflict re-read
    # can never converge: the design keeps a pending divergence, but the
    # PROJECT remove already landed and must surface as success.
    stub_project_furniture([instance_body(FI_1, 'quote')])
    @transport.respond(:get, "/designs/#{DESIGN_ID}/working-copy", 200,
                       working_copy_body([wc_item(FI_1), wc_item(FI_2)]))
    @transport.respond(:put, "/designs/#{DESIGN_ID}/working-copy", 409,
                       { 'error' => { 'code' => 'VERSION_CONFLICT', 'message' => 'el diseño cambió' } })
    @transport.respond(:post, "/furniture-instances/#{FI_1}:remove", 200,
                       instance_body(FI_1, 'quote', lifecycle: 'removed').merge('version' => 2))

    result = @placer.remove(FI_1)

    assert result['ok'], 'the project remove is the user-visible truth'
    assert_equal 'removed', result['code']
    assert_equal true, result['designPending']
  end

  def test_remove_erases_the_managed_local_root
    create_managed_root(FI_1)
    stub_remove_success

    result = @placer.remove(FI_1)

    assert result['ok']
    assert_equal true, result['localErased']
    assert_equal false, result['localPending']
    assert_nil PF::ManagedFurniture.locate(@model, MS.new(@model), FI_1)['entity'],
               'the local geometry leaves the model with the unit'
  end

  def test_remove_reports_no_local_geometry_when_the_unit_is_not_placed
    stub_remove_success

    result = @placer.remove(FI_1)

    assert result['ok']
    assert_equal false, result['localErased']
    assert_equal false, result['localPending']
  end

  def test_remove_reports_local_pending_when_the_erase_fails
    create_managed_root(FI_1)
    stub_remove_success
    builder = Object.new
    builder.define_singleton_method(:rollback_placement) { |_model, _entity| false }
    placer = build_placer_with_builder(builder)

    result = placer.remove(FI_1)

    assert result['ok'], 'the unit IS removed from the project even if the erase fails'
    assert_equal false, result['localErased']
    assert_equal true, result['localPending']
    assert_match(/borrala manualmente/, result['reason'])
  end

  def test_remove_reports_local_pending_on_duplicate_roots
    create_managed_root(FI_1)
    create_managed_root(FI_1)
    stub_remove_success

    result = @placer.remove(FI_1)

    assert result['ok']
    assert_equal true, result['localPending']
    assert_match(/duplicad/, result['reason'])
  end

  def test_parse_instance_requires_a_positive_version
    base = instance_body(FI_1, 'quote')

    assert_raises(PF::Contract::ContractError) do
      PF::Contract.parse_instance!(base.except('version'))
    end
    assert_raises(PF::Contract::ContractError) { PF::Contract.parse_instance!(base.merge('version' => 0)) }
    assert_raises(PF::Contract::ContractError) { PF::Contract.parse_instance!(base.merge('version' => '3')) }
    assert_equal 3, PF::Contract.parse_instance!(base.merge('version' => 3)).version
  end

  def list_body
    [instance_body(FI_1, 'quote'), instance_body(FI_2, 'quote'), instance_body(FI_3, 'quote')]
  end

  def top_level_furniture(model)
    store = MS.new(model)
    model.entities.instances.select do |entity|
      metadata = store.read(entity)
      metadata.is_a?(Hash) && metadata['kind'] == 'furnitureInstance'
    end
  end

  # Silent logger: placement logs go through SafeLogger elsewhere.
  class NullLogger
    def info(_event, _context = {}); end

    def warn(_event, _context = {}); end

    def error(_event, _context = {}); end
  end
end
