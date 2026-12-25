# frozen_string_literal: true

require 'stringio'
require_relative '../test_helper'
require_relative '../../src/granete_for_sketchup/logging'
require_relative '../../src/granete_for_sketchup/library/catalog_provider'
require_relative '../../src/granete_for_sketchup/library/layout_contract'
require_relative '../../src/granete_for_sketchup/metadata/store'
require_relative '../../src/granete_for_sketchup/assets/asset_resolver'
require_relative '../../src/granete_for_sketchup/assets/asset_loader'
require_relative '../../src/granete_for_sketchup/assets/texture_cache'
require_relative '../../src/granete_for_sketchup/model/furniture_builder'
require_relative '../../src/granete_for_sketchup/selection/capabilities'
require_relative '../../src/granete_for_sketchup/selection/selection_context'
require_relative '../../src/granete_for_sketchup/selection/capability_policy'
require_relative '../../src/granete_for_sketchup/selection/capability_reasons'
require_relative '../../src/granete_for_sketchup/selection/resolver'
require_relative '../../src/granete_for_sketchup/observers/selection_observer'
require_relative '../../src/granete_for_sketchup/tools/internal_component_move_tool'
require_relative '../../src/granete_for_sketchup/ui/component_authoring_bridge'
require_relative '../support/host_runtime'
require_relative '../../src/granete_for_sketchup/ui/dialog_controller'

# #467 / SU-AUTH-1 dialog wiring: direct internal-component authoring
# (move/add/duplicate/remove) rides the shared #498 coordinator through the
# versioned authoring_mutation channel, echoes the full #477 occurrence
# snapshot, syncs quantity-bound parameters, allocates distinct occurrence
# and relationship identities, and never mutates the host on rejection.
class DialogComponentAuthoringTest < Minitest::Test
  class StatusProvider
    def call
      { 'state' => 'configured', 'heading' => 'Conexión configurada', 'message' => 'x' }
    end
  end

  # Catalog double shaped like the #477 golden resolve: the base layout
  # carries the canonical cabinet (sides/door structural + one movable
  # `interno` shelf), quantity-bound parameters mirror the server's
  # PARAMETER_BINDING_CONFLICT cross-validation, and relationship-driven
  # machining follows every shelf occurrence (auto-materialized like the
  # server does when the authored echo carries no relationship for a copy).
  class ComponentAuthoringCatalog < Granete::SketchUpExtension::Library::StaticCatalogProvider
    attr_accessor :last_authoring_request, :last_authoring_result, :authoring_rejection,
                  :rename_proposed_ids

    def last_source
      'local'
    end

    def find_definition(definition_id)
      return AUTHORING_DEFINITION if definition_id == AUTHORING_DEFINITION['furniture_definition_id']

      super
    end

    # Like the server: shelfCount expands the default shelves.
    def resolved_layout(_definition_id, parameters = {}, _choices = {})
      body = base_layout_body
      count = (parameters || {}).fetch('shelfCount', 1).to_i
      shelf = body['components'].find { |c| c['componentDefinitionId'] == 'mod-comp-shelf' }
      body['components'].delete(shelf)
      body['components'] += Array.new(count) do |index|
        shelf.merge('componentInstanceId' => format('shelf-%02d', index + 1))
      end
      body
    end

    def resolve_authoring(request_payload)
      @last_authoring_request = request_payload
      furniture = request_payload['furniture'] || {}
      components = furniture['components'] || []

      if authoring_rejection
        code, message = authoring_rejection
        return rejected_result(request_payload, code, message)
      end

      # Server-side position range authority (#467): the envelope belongs to
      # Granete, never to the plugin.
      out_of_range = (furniture['components'] || []).any? do |c|
        t = c['transform'] && c['transform']['translationMm']
        t.is_a?(Array) && t.length == 3 &&
          (t[0].negative? || t[0] > 600 || t[1].negative? || t[1] > 560 ||
           t[2].negative? || t[2] > 720)
      end
      if out_of_range
        return rejected_result(request_payload, 'TRANSFORM_INVALID',
                               'la posición queda fuera del mueble (0-720 mm de alto)')
      end

      ids = components.map { |component| component['componentInstanceId'] }
      if ids.uniq.length != ids.length
        return rejected_result(request_payload, 'OCCURRENCE_DUPLICATE_ID',
                               'componentInstanceId repetido en el snapshot')
      end

      shelf_occurrences = components.select { |c| c['componentDefinitionId'] == 'mod-comp-shelf' }
      shelf_count = (furniture['parameters'] || {})['shelfCount']
      if shelf_count && shelf_count != shelf_occurrences.length
        return rejected_result(request_payload, 'PARAMETER_BINDING_CONFLICT',
                               'shelfCount no coincide con las ocurrencias de entrepaño')
      end

      result = accepted_result(request_payload, furniture, components, shelf_occurrences)
      @last_authoring_result = result
      result
    end

    AUTHORING_DEFINITION = {
      'furniture_definition_id' => 'kitchen-base-standard',
      'name' => 'Gabinete Base Estándar',
      'parameters' => [
        { 'name' => 'widthMm', 'defaultValue' => 600 },
        { 'name' => 'heightMm', 'defaultValue' => 720 },
        { 'name' => 'depthMm', 'defaultValue' => 560 },
        { 'name' => 'shelfCount', 'defaultValue' => 1, 'type' => 'number', 'integer' => true,
          'binding' => {
            'kind' => 'componentQuantity', 'componentId' => 'comp-shelf',
            'relationship' => {
              'kind' => 'shelf-support', 'sourceRole' => 'shelf-edge',
              'targets' => [
                { 'componentId' => 'comp-side', 'role' => 'inside-face' },
                { 'componentId' => 'comp-side-r', 'role' => 'inside-face' }
              ]
            }
          } }
      ]
    }.freeze

    IDENTITY_BASIS = { 'x' => [1, 0, 0], 'y' => [0, 1, 0], 'z' => [0, 0, 1] }.freeze

    BASE_BOARDS = [
      { 'componentInstanceId' => 'side-left-01', 'componentDefinitionId' => 'mod-comp-side',
        'catalogComponentId' => 'comp-side', 'slotId' => 'lateral_izquierdo',
        'name' => 'Lateral Izquierdo', 'role' => 'LATERAL',
        'transform' => { 'translationMm' => [0, 0, 0] }, 'dimensionsMm' => [18, 18, 684],
        'localTransform' => { 'translationMm' => [0, 0, 0], 'basis' => IDENTITY_BASIS },
        'widthMm' => 18, 'thicknessMm' => 18, 'lengthMm' => 684 },
      { 'componentInstanceId' => 'side-right-01', 'componentDefinitionId' => 'mod-comp-side-r',
        'catalogComponentId' => 'comp-side-r', 'slotId' => 'lateral_derecho',
        'name' => 'Lateral Derecho', 'role' => 'LATERAL',
        'transform' => { 'translationMm' => [582, 0, 0] }, 'dimensionsMm' => [18, 18, 684],
        'localTransform' => { 'translationMm' => [582, 0, 0], 'basis' => IDENTITY_BASIS },
        'widthMm' => 18, 'thicknessMm' => 18, 'lengthMm' => 684 },
      { 'componentInstanceId' => 'door-01', 'componentDefinitionId' => 'mod-comp-door',
        'catalogComponentId' => 'comp-door', 'slotId' => 'puerta',
        'name' => 'Puerta', 'role' => 'FRENTE',
        # #414 negative fixture: rotated basis with AABB min != authoritative
        # pose — proves echoes/persistence use localTransform.translationMm,
        # never the AABB convenience corner.
        'transform' => { 'translationMm' => [2, 44, 2] }, 'dimensionsMm' => [596, 18, 716],
        'localTransform' => {
          'translationMm' => [2, 560, 2],
          'basis' => { 'x' => [0, 1, 0], 'y' => [0, 0, 1], 'z' => [1, 0, 0] }
        },
        'widthMm' => 596, 'thicknessMm' => 18, 'lengthMm' => 716 },
      { 'componentInstanceId' => 'shelf-01', 'componentDefinitionId' => 'mod-comp-shelf',
        'catalogComponentId' => 'comp-shelf', 'slotId' => 'interno',
        'name' => 'Entrepaño', 'role' => 'INTERIOR',
        'authoringCapability' => { 'movable' => true, 'axis' => 'z' },
        'transform' => { 'translationMm' => [18, 18, 150] }, 'dimensionsMm' => [542, 18, 564],
        'localTransform' => { 'translationMm' => [18, 18, 150], 'basis' => IDENTITY_BASIS },
        'widthMm' => 542, 'thicknessMm' => 18, 'lengthMm' => 564 }
    ].freeze

    BASE_HARDWARE = [
      { 'placementId' => 'HP-TOP', 'hardwareId' => 'hw-hinge', 'name' => 'Bisagra TOP',
        'placementKind' => 'manual', 'hostComponentInstanceId' => 'door-01',
        'anchorFace' => 'front', 'offsetMm' => [298, 100],
        'transform' => { 'translationMm' => [298, 560, 100] } }
    ].freeze

    def base_layout_body
      {
        'furnitureDefinitionId' => 'kitchen-base-standard',
        'definitionName' => 'Gabinete Base Estándar',
        'transformContract' => 'granete.local-basis.v1',
        'dimensionsMm' => [600, 720, 560],
        'components' => BASE_BOARDS.map(&:dup),
        'hardware' => BASE_HARDWARE.map(&:dup)
      }
    end

    private

    def rejected_result(request_payload, code, message)
      body = {
        'schemaId' => 'granete.sketchup-authoring-resolve.v1',
        'schemaName' => 'granete.sketchup-authoring-resolve',
        'schemaVersion' => '1.0',
        'resolveContract' => 'granete.sketchup-authoring-resolve.v1',
        'status' => 'rejected',
        'responseMessageId' => "resolve-#{request_payload['messageId']}",
        'inReplyToMessageId' => request_payload['messageId'],
        'idempotencyKey' => request_payload['idempotencyKey'],
        'issues' => [
          { 'code' => code, 'message' => message, 'severity' => 'error',
            'entityId' => 'shelf-01', 'path' => 'furniture.components',
            'remediation' => 'Corregí la intención de autoría según el contrato.' }
        ]
      }
      Granete::SketchUpExtension::Library::AuthoringResolveContract.parse!(
        body, expected_request: request_payload
      )
    end

    def accepted_result(request_payload, furniture, components, _shelf_occurrences)
      authored_rels = furniture['relationships'] || []
      # Optional server-settled identity: with rename_proposed_ids the echo
      # settles a DIFFERENT id than the client proposal, proving the host is
      # driven by the ACCEPTED identity (design-A robustness proof).
      rename = lambda do |id|
        rename_proposed_ids && id.start_with?('ci-') ? 'shelf-accepted-01' : id
      end
      accepted_components = components.map do |component|
        component.merge('componentInstanceId' => rename.call(component['componentInstanceId']))
      end
      relationships = effective_relationships(authored_rels, accepted_components)

      snapshot_components = accepted_components.map do |component|
        base = BASE_BOARDS.find { |board| board['componentInstanceId'] == component['componentInstanceId'] }
        entry = {
          'componentInstanceId' => component['componentInstanceId'],
          'componentDefinitionId' => component['componentDefinitionId'],
          'catalogComponentId' => base ? base['catalogComponentId'] : 'comp-shelf',
          'role' => base ? base['role'] : 'INTERIOR'
        }
        entry['transform'] = component['transform'] if component['transform']
        entry
      end

      layout_boards = accepted_components.map do |component|
        board_for(component, BASE_BOARDS.find do |b|
          b['componentInstanceId'] == component['componentInstanceId']
        end)
      end
      placements = furniture['hardwarePlacements'] || []
      layout_hardware = placements.map do |placement|
        offset = placement['offsetMm'] || [0.0, 0.0]
        {
          'placementId' => placement['hardwarePlacementId'],
          'hardwareId' => placement['catalogHardwareId'],
          'name' => "Herraje #{placement['hardwarePlacementId']}",
          'placementKind' => placement['placementKind'] || 'manual',
          'hostComponentInstanceId' => placement['hostComponentInstanceId'],
          'anchorFace' => placement['anchorFace'] || 'front',
          'offsetMm' => offset,
          'transform' => { 'translationMm' => [offset[0], 560, offset[1]] }
        }
      end

      source_z = lambda do |relationship|
        source = accepted_components.find do |component|
          component['componentInstanceId'] == relationship.dig('source', 'componentInstanceId')
        end
        z = source && source['transform'] ? source['transform']['translationMm'][2] : 150
        z.to_f
      end

      shelf_ops = relationships.map do |relationship|
        {
          'operationId' => "op-#{relationship['relationshipId']}",
          'hostComponentInstanceId' => relationship['targets'].first['componentInstanceId'],
          'provenance' => {
            'sourceKind' => 'relationship',
            'relationshipId' => relationship['relationshipId']
          },
          'holes' => [
            { 'face' => 'left', 'xMm' => source_z.call(relationship), 'yMm' => 50.0,
              'diameterMm' => 15.0, 'depthMm' => 12.0, 'type' => 'shelf_support_hole' }
          ]
        }
      end
      manual_ops = placements.map do |placement|
        offset = placement['offsetMm'] || [0.0, 0.0]
        {
          'operationId' => "op-#{placement['hardwarePlacementId']}",
          'hostComponentInstanceId' => placement['hostComponentInstanceId'],
          'provenance' => {
            'sourceKind' => 'manualHardwarePlacement',
            'hardwarePlacementId' => placement['hardwarePlacementId']
          },
          'holes' => [
            { 'face' => placement['anchorFace'] || 'front', 'xMm' => offset[0].to_f,
              'yMm' => offset[1].to_f, 'diameterMm' => 35.0, 'depthMm' => 12.0,
              'type' => 'hinge_cup' }
          ]
        }
      end
      derived = relationships.map do |relationship|
        {
          'derivedHardwarePlacementId' => "dhp-#{relationship['relationshipId']}",
          'hostComponentInstanceId' => relationship['targets'].first['componentInstanceId'],
          'provenance' => {
            'sourceKind' => 'relationship',
            'relationshipId' => relationship['relationshipId']
          }
        }
      end

      body = {
        'schemaId' => 'granete.sketchup-authoring-resolve.v1',
        'schemaName' => 'granete.sketchup-authoring-resolve',
        'schemaVersion' => '1.0',
        'resolveContract' => 'granete.sketchup-authoring-resolve.v1',
        'status' => 'accepted',
        'responseMessageId' => "resolve-#{request_payload['messageId']}",
        'inReplyToMessageId' => request_payload['messageId'],
        'idempotencyKey' => request_payload['idempotencyKey'],
        'catalogRevision' => 'rev-component-authoring-1',
        'issues' => [],
        'normalizedSnapshot' => {
          'parameters' => {
            'shelfCount' => accepted_components.count do |component|
              component['componentDefinitionId'] == 'mod-comp-shelf'
            end
          }.merge(furniture['parameters'] || {}),
          'materialChoices' => furniture['materialChoices'] || {},
          'components' => snapshot_components,
          'relationships' => relationships,
          'hardwarePlacements' => placements.map do |placement|
            {
              'hardwarePlacementId' => placement['hardwarePlacementId'],
              'catalogHardwareId' => placement['catalogHardwareId'],
              'hostComponentInstanceId' => placement['hostComponentInstanceId'],
              'anchorFace' => placement['anchorFace'] || 'front',
              'offsetMm' => placement['offsetMm']
            }
          end
        },
        'resolved' => {
          'preflight' => {
            'scope' => 'authoring-resolve-subset', 'status' => 'clear',
            'preflightContract' => 'granete.manufacturing-preflight.v1', 'issues' => []
          },
          'layout' => {
            'furnitureDefinitionId' => 'kitchen-base-standard',
            'definitionName' => 'Gabinete Base Estándar',
            'transformContract' => 'granete.local-basis.v1',
            'dimensionsMm' => [600, 720, 560],
            'components' => layout_boards,
            'hardware' => layout_hardware
          },
          'machining' => {
            'operations' => shelf_ops + manual_ops,
            'derivedHardwarePlacements' => derived,
            'manufacturingFingerprint' => "sha256-#{Digest::SHA256.hexdigest(JSON.generate(layout_boards))}"
          }
        }
      }

      Granete::SketchUpExtension::Library::AuthoringResolveContract.parse!(
        body, expected_request: request_payload
      )
    end

    def board_for(component, base)
      translation = component['transform'] ? component['transform']['translationMm'] : nil
      local = translation || (base ? base['localTransform']['translationMm'] : [18, 18, 150])
      {
        'componentInstanceId' => component['componentInstanceId'],
        'componentDefinitionId' => component['componentDefinitionId'],
        'catalogComponentId' => base ? base['catalogComponentId'] : 'comp-shelf',
        'slotId' => base ? base['slotId'] : 'interno',
        'name' => base ? base['name'] : 'Entrepaño',
        'role' => base ? base['role'] : 'INTERIOR',
        'transform' => { 'translationMm' => local },
        'dimensionsMm' => base ? base['dimensionsMm'] : [542, 18, 564],
        'localTransform' => { 'translationMm' => local, 'basis' => IDENTITY_BASIS },
        'widthMm' => base ? base['widthMm'] : 542,
        'thicknessMm' => base ? base['thicknessMm'] : 18,
        'lengthMm' => base ? base['lengthMm'] : 564
      }
    end

    # Mirror of the server's bound-relationship materialization: every shelf
    # occurrence keeps a shelf-support relationship (authored identity wins,
    # missing ones materialize with deterministic parameter-* identities).
    def effective_relationships(authored, accepted_components)
      # Server-authoritative pruning (#467): relationships anchored on
      # occurrences the accepted snapshot dropped are stale-by-removal and
      # are removed HERE — the client echoed them verbatim.
      ids = accepted_components.map { |c| c['componentInstanceId'] }
      result = authored.select do |relationship|
        next false unless relationship['kind'] == 'shelf-support'

        ids.include?(relationship.dig('source', 'componentInstanceId')) &&
          relationship['targets'].is_a?(Array) &&
          relationship['targets'].all? { |t| ids.include?(t['componentInstanceId']) }
      end
      has = result.to_h { |relationship| [relationship.dig('source', 'componentInstanceId'), true] }
      accepted_components.each_with_index do |occurrence, index|
        next if has[occurrence['componentInstanceId']]
        next unless occurrence['componentDefinitionId'] == 'mod-comp-shelf'

        result += [{
          'relationshipId' => "parameter-shelfCount-#{index + 1}",
          'kind' => 'shelf-support',
          'source' => { 'componentInstanceId' => occurrence['componentInstanceId'],
                        'role' => 'shelf-edge' },
          'targets' => [
            { 'componentInstanceId' => 'side-left-01', 'role' => 'inside-face' },
            { 'componentInstanceId' => 'side-right-01', 'role' => 'inside-face' }
          ]
        }]
      end
      result
    end
  end

  def setup
    SketchupStub.reset!
    @logger = Granete::SketchUpExtension::SafeLogger.new(sink: StringIO.new)
    @model = Sketchup.active_model
    @store = Granete::SketchUpExtension::Metadata::Store.new(@model)
    @catalog = ComponentAuthoringCatalog.new
    @controller = Granete::SketchUpExtension::UserInterface::DialogController.new(
      logger: @logger,
      status_provider: StatusProvider.new,
      metadata_store: @store,
      catalog_provider: @catalog
    )
  end

  def place_canonical_cabinet(instance_ref)
    @instance_ref = instance_ref
    definition = @model.definitions.add("Granete · Mueble · #{instance_ref}")
    furniture = @model.active_entities.add_instance(definition, Geom::Transformation.identity)
    Granete::SketchUpExtension::Model::MetadataWriter.write_furniture(
      @store, furniture, instance_ref,
      { 'furniture_definition_id' => 'kitchen-base-standard' }, {}
    )

    dialog = @controller.show
    dialog.callbacks.fetch('update_furniture').call(
      nil, 'instanceId' => instance_ref, 'definitionId' => 'kitchen-base-standard'
    )
    furniture
  end

  def component_command(mutation, payload, instance_ref: nil, component_id: 'shelf-01')
    {
      'schemaId' => 'granete.sketchup-host-command.v1',
      'messageId' => "cmd-#{mutation}-1",
      'mutation' => mutation,
      'semanticTarget' => {
        'furnitureInstanceRef' => instance_ref || @instance_ref,
        'componentInstanceId' => component_id
      },
      'payload' => payload
    }
  end

  def submit_component_command(dialog, command)
    dialog.callbacks.fetch('authoring_mutation').call(nil, JSON.generate(command))
    dialog.executed_scripts.find { |script| script.include?(command['messageId']) }
  end

  def child_by_component_id(furniture, component_id)
    Granete::SketchUpExtension::Host::SelectionRestore
      .new(metadata_store_factory: ->(_) { @store }, model_provider: -> { @model })
      .send(:locate_child, furniture, 'componentInstanceId' => component_id)
  end

  def child_ids(furniture)
    furniture.definition.entities.map do |entity|
      @store.read(entity)&.dig('identity', 'componentInstanceId')
    end.compact
  end

  def test_select_shelf_exposes_exact_identity_and_internal_capabilities
    furniture = place_canonical_cabinet('inst-cap')
    shelf = child_by_component_id(furniture, 'shelf-01')
    refute_nil shelf

    context = Granete::SketchUpExtension::Selection::Resolver
              .new(metadata_store: @store,
                   catalog_provider: @catalog, model_provider: -> { @model })
              .resolve(shelf)

    assert_equal 'part', context.kind
    assert_equal 'shelf-01', context.component_instance_id
    assert_equal 'mod-comp-shelf', context.component_definition_id
    assert_equal 'interno', context.component_placement
    assert_equal({ 'movable' => true, 'axis' => 'z' }, context.authoring_capability)
    assert context.capabilities.supported?('canMoveWithinConstraint')
    assert context.capabilities.supported?('canDuplicate')
    assert context.capabilities.supported?('canAddRelated')
    assert context.capabilities.supported?('canRemove')
    refute context.capabilities.supported?('canChangeJoinery')
  end

  def test_structural_part_capabilities_stay_unsupported_with_reason
    furniture = place_canonical_cabinet('inst-struct')
    door = child_by_component_id(furniture, 'door-01')
    refute_nil door

    context = Granete::SketchUpExtension::Selection::Resolver
              .new(metadata_store: @store,
                   catalog_provider: @catalog, model_provider: -> { @model })
              .resolve(door)

    assert_equal 'part', context.kind
    assert_equal 'puerta', context.component_placement
    refute context.capabilities.supported?('canMoveWithinConstraint')
    refute_nil context.capabilities['canMoveWithinConstraint'].reason
  end

  def test_move_shelf_updates_pose_and_dependent_machining_preserving_identity
    furniture = place_canonical_cabinet('inst-move')
    dialog = @controller.show

    script = submit_component_command(dialog, component_command('move_component', { 'translationMm' => [18, 18, 520] }))
    refute_nil script
    assert_includes script, '"outcome":"committed"'

    # Authoritative request shape: full occurrence echo, target transform
    # override, quantity parameter echoed consistently.
    request = @catalog.last_authoring_request['furniture']
    moved = request['components'].find { |c| c['componentInstanceId'] == 'shelf-01' }
    assert_equal [18, 18, 520], moved['transform']['translationMm']
    assert_equal 'assembly', moved['transform']['frame']
    assert_equal 4, request['components'].length
    assert_equal 1, request['parameters']['shelfCount']

    # Dependent relationship machining follows the shelf (side-panel holes
    # now at z=520); identity and pose metadata survive the atomic rebuild.
    shelf_op = @catalog.last_authoring_result.operations.find do |op|
      op.provenance['sourceKind'] == 'relationship'
    end
    refute_nil shelf_op
    assert_equal 520.0, shelf_op.holes.first['xMm']

    rebuilt_shelf = child_by_component_id(furniture, 'shelf-01')
    refute_nil rebuilt_shelf, 'componentInstanceId must survive the rebuild'
    meta = @store.read(rebuilt_shelf)
    assert_equal 'shelf-01', meta.dig('identity', 'componentInstanceId')
    assert_equal 'interno', meta.dig('intent', 'placement')
    assert_equal [18, 18, 520], meta.dig('intent', 'assemblyTranslationMm')
    refute_nil child_by_component_id(furniture, 'door-01'), 'door must remain'

    # #1861: only the edited occurrence authors a pose. A part nobody moved
    # is always re-resolved, never re-sent stale.
    echoed_door = request['components'].find { |c| c['componentInstanceId'] == 'door-01' }
    refute echoed_door.key?('transform'), 'an unedited part never authors its pose'

    # #414 negative proof: persisted poses carry the AUTHORITATIVE
    # localTransform translation — never the AABB min corner.
    door_meta = @store.read(child_by_component_id(furniture, 'door-01'))
    assert_equal [2.0, 560.0, 2.0], door_meta.dig('intent', 'assemblyTranslationMm'),
                 'the persisted pose is the authoritative localTransform translation'
    refute_equal [2.0, 44.0, 2.0], door_meta.dig('intent', 'assemblyTranslationMm')

    assert_equal [rebuilt_shelf], @model.selection.to_a,
                 'selection must restore to the exact occurrence by identity'
  end

  # --- #1861: edits accumulate -------------------------------------------

  def shelf_z(furniture, component_id = 'shelf-01')
    @store.read(child_by_component_id(furniture, component_id)).dig('intent', 'assemblyTranslationMm', 2)
  end

  def run_component(dialog, mutation, payload, component_id: 'shelf-01', message_id: "#{mutation}-n")
    command = component_command(mutation, payload, component_id: component_id).merge('messageId' => message_id)
    script = submit_component_command(dialog, command)
    assert_includes script, '"outcome":"committed"'
    @catalog.last_authoring_request['furniture']
  end

  def update_parameters(dialog, parameters)
    dialog.callbacks.fetch('update_furniture').call(
      nil, 'instanceId' => @instance_ref, 'definitionId' => 'kitchen-base-standard', 'parameters' => parameters
    )
  end

  def added_ids(furniture)
    child_ids(furniture).select { |id| id.start_with?('ci-') }
  end

  def test_dimension_edit_keeps_the_moved_shelf
    furniture = place_canonical_cabinet('inst-keep-dim')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })

    update_parameters(dialog, 'widthMm' => 700, 'shelfCount' => 1)

    assert_equal 520.0, shelf_z(furniture)
    assert_equal 700, @store.read(furniture).dig('intent', 'parameters', 'widthMm')
    refute @catalog.last_authoring_request['furniture'].key?('relationships'),
           'new values re-derive the relationships: a stale set would win as authored'
  end

  def test_adding_a_shelf_keeps_the_moved_one_and_the_new_one_stays_editable
    furniture = place_canonical_cabinet('inst-keep-add')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] }, message_id: 'm1')
    run_component(dialog, 'add_component', { 'translationMm' => [18, 18, 420] }, message_id: 'm2')
    first = added_ids(furniture).first
    assert_equal 520.0, shelf_z(furniture)

    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 300] },
                  component_id: first, message_id: 'm3')
    run_component(dialog, 'add_component', { 'translationMm' => [18, 18, 640] }, message_id: 'm4')

    assert_equal 2, added_ids(furniture).length, 'a second added shelf never replaces the first'
    assert_equal [300.0, 520.0, 640.0], (added_ids(furniture) + ['shelf-01']).map { |id| shelf_z(furniture, id) }.sort

    run_component(dialog, 'remove_component', {}, component_id: first, message_id: 'm5')
    assert_equal [520.0, 640.0], (added_ids(furniture) + ['shelf-01']).map { |id| shelf_z(furniture, id) }.sort
  end

  def test_removing_a_shelf_survives_later_edits
    furniture = place_canonical_cabinet('inst-keep-remove')
    dialog = @controller.show
    run_component(dialog, 'add_component', { 'translationMm' => [18, 18, 420] }, message_id: 'm1')
    added = added_ids(furniture).first
    run_component(dialog, 'remove_component', {}, component_id: 'shelf-01', message_id: 'm2')
    update_parameters(dialog, 'widthMm' => 650, 'shelfCount' => 1)

    refute_includes child_ids(furniture), 'shelf-01'
    assert_equal 420.0, shelf_z(furniture, added)
  end

  def test_changing_the_shelf_count_keeps_the_positioned_ones
    furniture = place_canonical_cabinet('inst-keep-count')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })

    update_parameters(dialog, 'widthMm' => 600, 'shelfCount' => 2)
    assert_equal %w[shelf-01 shelf-02], child_ids(furniture).grep(/shelf/).sort
    assert_equal 520.0, shelf_z(furniture)

    update_parameters(dialog, 'widthMm' => 600, 'shelfCount' => 1)
    assert_equal ['shelf-01'], child_ids(furniture).grep(/shelf/)
    assert_equal 520.0, shelf_z(furniture)
  end

  def test_server_settled_identity_is_the_one_remembered
    @catalog.rename_proposed_ids = true
    furniture = place_canonical_cabinet('inst-keep-rename')
    dialog = @controller.show
    run_component(dialog, 'add_component', { 'translationMm' => [18, 18, 420] })
    update_parameters(dialog, 'widthMm' => 650, 'shelfCount' => 2)

    assert_equal 420.0, shelf_z(furniture, 'shelf-accepted-01')
  end

  def give_identity(furniture, id)
    metadata = @store.read(furniture)
    metadata['identity']['furnitureInstanceId'] = id
    @store.write(furniture, metadata)
  end

  def discard(dialog, *ids)
    dialog.callbacks.fetch('discard_inner_edits').call(nil, JSON.generate('furnitureInstanceIds' => ids))
    script = dialog.executed_scripts.reverse.find { |entry| entry.include?('onInnerEditsDiscarded') }
    JSON.parse(script[/onInnerEditsDiscarded\((.*)\)/m, 1])
  end

  # #1864: the way out of the publication guard.
  def test_discarding_inner_edits_returns_to_the_definition
    furniture = place_canonical_cabinet('inst-discard')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })
    give_identity(furniture, 'fi-discard')

    assert_equal({ 'ok' => true, 'count' => 1, 'reason' => nil }, discard(dialog, 'fi-discard'))
    assert_equal 150, shelf_z(furniture)
    assert_nil @store.read(furniture)['authoringEdits']
    assert_equal 0, discard(dialog, 'fi-discard')['count']
  end

  def test_failed_discard_keeps_every_edit
    furniture = place_canonical_cabinet('inst-discard-fail')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })
    give_identity(furniture, 'fi-discard-fail')
    before = @store.read(furniture)
    @catalog.define_singleton_method(:resolved_native_layout) { |*| nil }

    result = discard(dialog, 'fi-discard-fail')

    refute result['ok']
    refute_empty result['reason']
    assert_equal before, @store.read(furniture)
  end

  # A new opening/grip redraws the placed furniture: what was edited inside
  # it stays.
  def test_opening_convergence_keeps_the_edits
    furniture = place_canonical_cabinet('inst-keep-opening')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })

    command = @controller.send(:design_opening_rebuild_command, furniture,
                               @catalog.find_definition('kitchen-base-standard'), nil)
    outcome = @controller.send(:mutation_coordinator).execute_batch([command])

    assert outcome.committed?, outcome.reason
    assert_equal 520.0, shelf_z(furniture)
    refute_nil @store.read(furniture)['authoringEdits']
  end

  def test_opening_convergence_keeps_unsynchronized_changes_marked
    furniture = place_canonical_cabinet('inst-dirty-opening')
    @controller.show
    [true, false].each do |pending|
      metadata = @store.read(furniture)
      pending ? metadata['authoringDirty'] = true : metadata.delete('authoringDirty')
      @store.write(furniture, metadata)
      command = @controller.send(:design_opening_rebuild_command, furniture,
                                 @catalog.find_definition('kitchen-base-standard'), nil)

      assert @controller.send(:mutation_coordinator).execute_batch([command]).committed?
      assert_equal pending, @store.read(furniture)['authoringDirty'] == true
    end
  end

  # The channel is drawn inside the furniture: where the furniture stands in
  # the room changes nothing.
  def test_channel_box_ignores_the_furniture_position
    box = Geom::BoundingBox.new(1.0, 1.0, 1.0)
    box.min = Geom::Point3d.new(1, 2, 3)
    box.max = Geom::Point3d.new(11, 3, 30)
    min, max = @controller.send(:design_opening_local_bounds_mm, Struct.new(:bounds).new(box))
    assert_equal([25.4, 50.8, 76.2], min.map { |value| value.round(3) })
    assert_equal([279.4, 76.2, 762.0], max.map { |value| value.round(3) })
  end

  # The furniture resolves with ITS grip and opening (#1264/#1532), whatever
  # is being edited.
  def test_every_edit_resolves_in_the_design_and_identity_of_the_furniture
    furniture = place_canonical_cabinet('fi-0001')
    metadata = @store.read(furniture)
    metadata['identity']['furnitureInstanceId'] = 'fi-0001'
    @store.write(furniture, metadata)
    connection = Granete::SketchUpExtension::Connection::ModelBinding
    connection::Store.new(@model).write!(connection::Binding.new(
                                           project_id: '11111111-1111-4111-8111-111111111111',
                                           design_id: '22222222-2222-4222-8222-222222222222',
                                           base_revision_id: '33333333-3333-4333-8333-333333333333'
                                         ))
    calls = []
    @catalog.define_singleton_method(:resolved_native_layout) do |*args|
      calls << args[3..]
      super(*args)
    end
    dialog = @controller.show

    request = run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })
    assert_equal %w[22222222-2222-4222-8222-222222222222 fi-0001],
                 request.values_at('designId', 'furnitureInstanceId')
    update_parameters(dialog, 'widthMm' => 700, 'shelfCount' => 1)
    assert_equal %w[22222222-2222-4222-8222-222222222222 fi-0001],
                 @catalog.last_authoring_request['furniture'].values_at('designId', 'furnitureInstanceId')
    assert_equal [%w[22222222-2222-4222-8222-222222222222 fi-0001]], calls.uniq
  end

  def test_rejected_edit_leaves_the_remembered_set_untouched
    furniture = place_canonical_cabinet('inst-keep-reject')
    dialog = @controller.show
    run_component(dialog, 'move_component', { 'translationMm' => [18, 18, 520] })
    before = @store.read(furniture)

    script = submit_component_command(dialog, component_command('move_component', { 'translationMm' => [18, 18, 9999] })
                                                .merge('messageId' => 'bad'))
    assert_includes script, '"outcome":"rejected"'
    assert_equal before, @store.read(furniture)
  end

  def test_move_structural_part_is_rejected_without_mutation
    furniture = place_canonical_cabinet('inst-structural-move')
    children_before = child_ids(furniture)
    dialog = @controller.show

    script = submit_component_command(dialog, component_command(
                                                'move_component', { 'translationMm' => [5, 5, 5] },
                                                component_id: 'door-01'
                                              ))
    refute_nil script
    assert_includes script, '"outcome":"rejected"'
    assert_includes script, 'OCCURRENCE_COUNT_UNSUPPORTED'
    assert_nil @catalog.last_authoring_request, 'no resolve may leave the plugin'
    assert_equal children_before, child_ids(furniture), 'hierarchy must stay intact'
  end

  def test_move_out_of_furniture_bounds_is_rejected_by_the_server_not_locally
    furniture = place_canonical_cabinet('inst-range')
    children_before = child_ids(furniture)
    dialog = @controller.show

    # The request LEAVES the plugin (no local envelope decision) and only the
    # authoritative resolve rejects it with the canonical code + range.
    script = submit_component_command(dialog,
                                      component_command('move_component', { 'translationMm' => [18, 18, 900] }))
    refute_nil script
    assert_includes script, '"outcome":"rejected"'
    assert_includes script, 'TRANSFORM_INVALID'
    assert_includes script, 'fuera del mueble'
    refute_nil @catalog.last_authoring_request,
               'range validity is server authority: the request must leave the plugin'
    assert_equal children_before, child_ids(furniture)
  end

  def test_move_with_malformed_position_is_rejected_locally_as_transport_shape
    place_canonical_cabinet('inst-shape')
    dialog = @controller.show

    script = submit_component_command(dialog,
                                      component_command('move_component', { 'translationMm' => [18, 'x', 200] }))
    refute_nil script
    assert_includes script, '"outcome":"rejected"'
    assert_includes script, 'TRANSFORM_INVALID'
    assert_nil @catalog.last_authoring_request,
               'malformed transport shape never reaches the server'
  end

  def test_add_second_shelf_shares_definition_with_distinct_identity
    furniture = place_canonical_cabinet('inst-add')
    dialog = @controller.show

    script = submit_component_command(dialog, component_command('add_component', { 'translationMm' => [18, 18, 420] }))
    refute_nil script
    assert_includes script, '"outcome":"committed"'

    request = @catalog.last_authoring_request['furniture']
    shelves = request['components'].select { |c| c['componentDefinitionId'] == 'mod-comp-shelf' }
    assert_equal 2, shelves.length
    assert_equal 2, shelves.map { |c| c['componentInstanceId'] }.uniq.length,
                 'each occurrence needs its own componentInstanceId'
    assert_equal %w[mod-comp-shelf mod-comp-shelf], shelves.map { |c| c['componentDefinitionId'] },
                 'the reusable definition is shared'
    assert_equal 2, request['parameters']['shelfCount'],
                 'the quantity-bound parameter must stay consistent'

    # The client NEVER authors relationship topology: no relationship for the
    # new occurrence rides the request — the server materializes it.
    proposed_new = (shelves.map { |c| c['componentInstanceId'] } - ['shelf-01']).first
    authored_for_new = (request['relationships'] || []).select do |relationship|
      relationship.dig('source', 'componentInstanceId') == proposed_new
    end
    assert_empty authored_for_new,
                 'relationship topology must be server-authored, never client-constructed'

    refute_nil child_by_component_id(furniture, 'shelf-01')
    refute_nil child_by_component_id(furniture, proposed_new),
               'the new occurrence must render after the atomic rebuild'

    assert_equal 2, @catalog.last_authoring_result.operations.count { |op|
      op.provenance['sourceKind'] == 'relationship'
    }, 'each shelf drives its dependent machining'

    # The persisted relationship set is the server-materialized echo with
    # server-owned identities (one per occurrence, non-colliding).
    furniture_relationships = @store.read(furniture)['relationships']
    assert_equal 2, furniture_relationships.length
    sources = furniture_relationships.map { |r| r.dig('source', 'componentInstanceId') }
    assert_equal sources.uniq.length, sources.length
    furniture_relationships.each do |relationship|
      refute_match(/\Arel-/, relationship['relationshipId'],
                   'no client-minted relationship identity may persist')
    end
  end

  def test_duplicate_allocates_new_occurrence_and_relationship_identities
    furniture = place_canonical_cabinet('inst-dup')
    dialog = @controller.show

    script = submit_component_command(dialog,
                                      component_command('duplicate_component', { 'translationMm' => [18, 18, 300] }))
    refute_nil script
    assert_includes script, '"outcome":"committed"'

    request = @catalog.last_authoring_request['furniture']
    shelves = request['components'].select { |c| c['componentDefinitionId'] == 'mod-comp-shelf' }
    assert_equal 2, shelves.length
    new_ids = shelves.map { |c| c['componentInstanceId'] }
    assert_equal 2, new_ids.uniq.length, 'each duplicate occurrence has its own identity'
    duplicate_id = (new_ids - ['shelf-01']).first
    refute_nil duplicate_id, 'duplicate never reuses the source identity'
    assert_match(/\Aci-/, duplicate_id)

    # No client-authored relationship for the duplicate — server topology.
    authored_for_new = (request['relationships'] || []).select do |relationship|
      relationship.dig('source', 'componentInstanceId') == duplicate_id
    end
    assert_empty authored_for_new,
                 'the duplicate relationship is server-materialized, never client-built'

    refute_nil child_by_component_id(furniture, new_ids.first)
    refute_nil child_by_component_id(furniture, new_ids.last),
               'both occurrences render after the rebuild'
  end

  # Required proof (#467 final correction): the draft/proposal id may differ
  # from the ACCEPTED id — the host renders, stamps and SELECTS the accepted
  # occurrence.
  def test_accepted_identity_drives_host_rendering_metadata_and_selection
    furniture = place_canonical_cabinet('inst-accepted')
    @catalog.rename_proposed_ids = true
    dialog = @controller.show

    script = submit_component_command(dialog, component_command('add_component', { 'translationMm' => [18, 18, 420] }))
    refute_nil script
    assert_includes script, '"outcome":"committed"'

    request = @catalog.last_authoring_request['furniture']
    proposed = (request['components'].map { |c| c['componentInstanceId'] } - child_ids(furniture)).first
    assert_match(/\Aci-/, proposed, 'the client proposed a draft occurrence id')

    accepted = child_by_component_id(furniture, 'shelf-accepted-01')
    refute_nil accepted, 'the host renders the ACCEPTED occurrence identity'
    assert_equal 'shelf-accepted-01', @store.read(accepted).dig('identity', 'componentInstanceId')
    assert_nil child_by_component_id(furniture, proposed),
               'the draft id never becomes productive truth'

    assert_equal [accepted], @model.selection.to_a,
                 'selection restores to the ACCEPTED new occurrence by identity'
  end

  def test_remove_shelf_drops_only_its_dependent_relationships_and_machining
    furniture = place_canonical_cabinet('inst-remove')
    # Seed the last-accepted relationship state: the shelf-anchored
    # relationship plus an independent one (what a previous accepted resolve
    # would have persisted). The removal echo must carry BOTH verbatim.
    persisted = [
      { 'relationshipId' => 'rel-shelf-01', 'kind' => 'shelf-support',
        'source' => { 'componentInstanceId' => 'shelf-01', 'role' => 'shelf-edge' },
        'targets' => [
          { 'componentInstanceId' => 'side-left-01', 'role' => 'inside-face' },
          { 'componentInstanceId' => 'side-right-01', 'role' => 'inside-face' }
        ] },
      { 'relationshipId' => 'rel-door-support', 'kind' => 'shelf-support',
        'source' => { 'componentInstanceId' => 'door-01', 'role' => 'shelf-edge' },
        'targets' => [
          { 'componentInstanceId' => 'side-left-01', 'role' => 'inside-face' }
        ] }
    ]
    payload = @store.read(furniture)
    payload['relationships'] = persisted
    @store.write(furniture, payload)
    dialog = @controller.show

    script = submit_component_command(dialog, component_command('remove_component', {}))
    refute_nil script
    assert_includes script, '"outcome":"committed"'

    request = @catalog.last_authoring_request['furniture']
    assert_equal 3, request['components'].length, 'the shelf occurrence is dropped'
    assert_equal 0, request['parameters']['shelfCount']
    # The removal echo carries the LAST-ACCEPTED relationship set VERBATIM —
    # including the shelf-anchored relationship. Ruby never filters topology:
    # the server prunes stale anchors authoritatively.
    anchored = persisted.any? { |r| r.dig('source', 'componentInstanceId') == 'shelf-01' }
    assert anchored, 'the persisted set contains the shelf-anchored relationship'
    assert_equal persisted, request['relationships'],
                 'the removal echo is the last-accepted set verbatim, unfiltered'

    assert_nil child_by_component_id(furniture, 'shelf-01'), 'the occurrence is gone'
    refute_nil child_by_component_id(furniture, 'door-01'), 'unrelated components stay'
    refute_nil child_by_component_id(furniture, 'side-left-01')

    # Server-owned cleanup: the stale shelf-anchored relationship is pruned
    # while the INDEPENDENT relationship survives EXACTLY (identity, source,
    # targets) — with its derived machining and provenance.
    survived = @catalog.last_authoring_result.normalized_snapshot['relationships']
    assert_equal %w[rel-door-support], survived.map { |r| r['relationshipId'] },
                 'only the independent relationship survives'
    expected = persisted.find { |r| r['relationshipId'] == 'rel-door-support' }
    assert_equal [expected], survived, 'the independent relationship survives exactly'
    survived.each do |relationship|
      refute references_component?(relationship, 'shelf-01'),
             'no orphan reference to the removed shelf may survive'
    end

    ops = @catalog.last_authoring_result.operations
    assert_equal 1, ops.count { |op|
      op.provenance['sourceKind'] == 'relationship' &&
        op.provenance['relationshipId'] == 'rel-door-support'
    }, 'the independent relationship keeps its derived machining'
    assert_equal 0, ops.count { |op|
      op.provenance['sourceKind'] == 'relationship' &&
        op.provenance['relationshipId'] == 'rel-shelf-01'
    }, 'shelf-dependent machining is removed with the occurrence'
    assert_equal 1, ops.count { |op|
      op.provenance['sourceKind'] == 'manualHardwarePlacement'
    }, 'unrelated manual machining survives'

    assert_equal %w[rel-door-support], @store.read(furniture)['relationships'].map { |r| r['relationshipId'] },
                 'the persisted state keeps exactly the surviving relationship'
  end

  def references_component?(relationship, component_id)
    relationship.dig('source', 'componentInstanceId') == component_id ||
      relationship['targets'].any? { |t| t['componentInstanceId'] == component_id }
  end

  def test_failed_resolve_leaves_previous_hierarchy_and_metadata_intact
    furniture = place_canonical_cabinet('inst-fail')
    children_before = child_ids(furniture)
    meta_before = @store.read(furniture)
    dialog = @controller.show

    @catalog.authoring_rejection = ['PARAMETER_BINDING_CONFLICT', 'shelfCount no coincide']
    script = submit_component_command(dialog, component_command('move_component', { 'translationMm' => [18, 18, 400] }))
    refute_nil script
    assert_includes script, '"outcome":"rejected"'
    assert_includes script, 'PARAMETER_BINDING_CONFLICT'

    assert_equal children_before, child_ids(furniture)
    assert_equal meta_before, @store.read(furniture)
  end

  def test_component_mutations_ride_the_versioned_channel_contract
    furniture = place_canonical_cabinet('inst-channel')
    dialog = @controller.show

    invalid = component_command('move_shelf', { 'translationMm' => [1, 1, 1] })
    children_before = child_ids(furniture)
    dialog.callbacks.fetch('authoring_mutation').call(nil, JSON.generate(invalid))

    mutation_script = dialog.executed_scripts.reverse.find { |s| s.include?('onMutationState') }
    refute_nil mutation_script
    assert_includes mutation_script, '"outcome":"rejected"'
    assert_includes mutation_script, 'Mutación desconocida'
    assert_equal children_before, child_ids(furniture),
                 'an unknown mutation never touches the productive hierarchy'
  end

  def test_viewport_move_with_invalid_capability_fails_closed_before_the_tool
    furniture = place_canonical_cabinet('inst-axis-guard')
    shelf = child_by_component_id(furniture, 'shelf-01')
    payload = @store.read(shelf)
    payload['intent']['authoringCapability'] = { 'movable' => true, 'axis' => 'w' }
    @store.write(shelf, payload)
    dialog = @controller.show

    @controller.handle_component_viewport_move(
      dialog,
      JSON.generate('semanticTarget' => { 'furnitureInstanceRef' => 'inst-axis-guard',
                                          'componentInstanceId' => 'shelf-01' })
    )

    script = dialog.executed_scripts.reverse.find { |s| s.include?('onMutationState') }
    refute_nil script
    assert_includes script, '"outcome":"rejected"'
    assert_includes script, 'componente interno movible'
  end

  def test_committed_mutation_invalidates_preflight_for_both_lookup_keys
    place_canonical_cabinet('inst-preflight')
    dialog = @controller.show

    submit_component_command(dialog, component_command('move_component', { 'translationMm' => [18, 18, 500] }))

    preflight_script = dialog.executed_scripts.find { |s| s.include?('onPreflightState') }
    refute_nil preflight_script, 'a committed component edit must invalidate preflight'
    assert_includes preflight_script, '"state":"stale"'
  end
end
