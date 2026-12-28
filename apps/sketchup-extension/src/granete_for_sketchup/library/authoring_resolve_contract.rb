# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Library
      # Structured transport failure of the authoring resolve (#477). Carries
      # the stable issue codes (and the HTTP status) so UI/host code branches
      # on `issues.map(&:code)` — never on localized message substrings.
      class AuthoringResolveError < LayoutResolutionError
        attr_reader :issues, :status

        def initialize(message, status: nil, issues: [])
          super(message)
          @status = status
          @issues = issues
        end
      end

      # One structured ContractIssue of the resolve envelope.
      class AuthoringResolveIssue
        attr_reader :code, :severity, :message, :entity_id, :path, :remediation, :details

        def initialize(raw)
          @code = raw['code'].to_s
          @severity = raw['severity'].to_s
          @message = raw['message'].to_s
          @entity_id = raw['entityId']
          @path = raw['path']
          @remediation = raw['remediation']
          @details = raw['details'] || {}
        end
      end

      # One derived machining operation with provenance (#356 wire shape).
      # provenance keeps exactly one source variant — the parser fails closed
      # on ambiguous/empty provenance instead of guessing.
      class AuthoringMachiningOperation
        attr_reader :operation_id, :host_component_instance_id, :provenance, :holes, :routing_cuts

        def initialize(operation_id:, host_component_instance_id:, provenance:, holes:, routing_cuts: [])
          @operation_id = operation_id
          @host_component_instance_id = host_component_instance_id
          @provenance = provenance
          @holes = holes
          @routing_cuts = routing_cuts
        end

        def relationship_id
          provenance['relationshipId']
        end

        def hardware_placement_id
          provenance['hardwarePlacementId']
        end
      end

      # The parsed authoring resolve result. Ruby is a CONSUMER: identity,
      # geometry, machining and fingerprints are Granete-resolved truth; this
      # object never recomputes them and the normalized snapshot is the only
      # input the next authoring request may echo. `preflight_status` /
      # `preflight_issues` keep the authoritative manufacturing preflight
      # subset (#466 review): a pure passthrough of what Granete returned —
      # ready/warning can never be derived from local parameter validity.
      class AuthoringResolveResult
        attr_reader :status, :issues, :layout, :operations, :derived_hardware_placements,
                    :manufacturing_fingerprint, :catalog_revision, :correlation,
                    :normalized_snapshot, :preflight_status, :preflight_issues

        def initialize(status:, issues:, layout: nil, machining: {},
                       correlation: {}, normalized_snapshot: nil, catalog_revision: nil,
                       preflight_status: nil, preflight_issues: [])
          @status = status
          @issues = issues
          @layout = layout
          @operations = machining.fetch(:operations, [])
          @derived_hardware_placements = machining.fetch(:derived_hardware_placements, [])
          @manufacturing_fingerprint = machining[:manufacturing_fingerprint]
          @catalog_revision = catalog_revision
          @correlation = correlation
          @normalized_snapshot = normalized_snapshot
          @preflight_status = preflight_status
          @preflight_issues = preflight_issues
        end

        def accepted?
          status == 'accepted'
        end

        def response_message_id
          correlation['responseMessageId']
        end

        def in_reply_to_message_id
          correlation['inReplyToMessageId']
        end

        def idempotency_key
          correlation['idempotencyKey']
        end
      end

      # #1302/§13.3: the resolved subtraction boxes of a routing operation —
      # the plugin never recomputes them; a malformed box fails closed.
      module AuthoringResolveRoutingCuts
        ROUTING_CUT_KEYS = %w[startMm sizeMm].freeze

        module_function

        def parse(raw, context)
          return [] if raw.nil?

          unless raw.is_a?(Array)
            raise AuthoringResolveContract::ContractError,
                  "Cortes de routing inválidos en #{context}"
          end

          raw.map do |cut|
            unless valid?(cut)
              raise AuthoringResolveContract::ContractError,
                    "Corte de routing con campos inválidos en #{context}"
            end

            cut
          end
        end

        def valid?(cut)
          return false unless cut.is_a?(Hash) && cut.keys.sort == ROUTING_CUT_KEYS.sort

          %w[startMm sizeMm].all? do |key|
            cut[key].is_a?(Array) && cut[key].length == 3 && cut[key].all? { |value| finite_number?(value) }
          end && cut['sizeMm'].all?(&:positive?)
        end

        def finite_number?(value)
          value.is_a?(Numeric) && value.to_f.finite?
        end
      end

      # Wire-level validation of the machining/snapshot sections.
      # Fail-closed on shape violations: ambiguous provenance, unknown hole
      # faces or a broken fingerprint never parse into a usable result.
      module AuthoringResolveWireParsing
        PROVENANCE_SOURCE_KINDS = %w[relationship manualHardwarePlacement openingProfile assemblyMemberHost].freeze
        HOLE_FACES = %w[front back left right top bottom].freeze
        HOLE_KEYS = %w[face xMm yMm diameterMm depthMm type].freeze

        module_function

        def operations(raw)
          raise AuthoringResolveContract::ContractError, 'Operaciones de machining inválidas' unless raw.is_a?(Array)

          parsed = raw.map { |operation| operation(operation) }
          AuthoringResolveContract.ensure_unique!(parsed.map(&:operation_id), 'operationId de machining')
          parsed
        end

        def operation(raw)
          raise AuthoringResolveContract::ContractError, 'Operación de machining inválida' unless raw.is_a?(Hash)

          operation_id = raw['operationId']
          host = raw['hostComponentInstanceId']
          unless operation_id.is_a?(String) && !operation_id.empty? &&
                 host.is_a?(String) && !host.empty?
            raise AuthoringResolveContract::ContractError, 'Operación de machining sin identidad estable'
          end

          AuthoringMachiningOperation.new(
            operation_id: operation_id,
            host_component_instance_id: host,
            provenance: provenance(raw['provenance'], operation_id),
            holes: holes(raw['holes'], operation_id),
            routing_cuts: AuthoringResolveRoutingCuts.parse(raw['routingCuts'], operation_id)
          )
        end

        # Exactly one provenance variant: empty or ambiguous combinations are
        # contract violations (#346 §6), never a guess. Relationship may carry
        # familyId (#874 J2-A) and the versioned recipe identity (#874 J2-B);
        # openingProfile names the pinned profile + grip boundary it derives
        # from (#1302/§13.3). Every field stays optional beyond the required
        # identity keys and unknown keys fail.
        PROVENANCE_KEYS = %w[relationshipId jointPlacementId hardwarePlacementId catalogRuleId familyId
                             recipeRevision technicalProfileId technicalProfileRevision sourceKind
                             openingProfileId boundary assemblyInstanceId memberId].freeze

        PROVENANCE_REQUIRED_KEYS = {
          'relationship' => %w[relationshipId],
          'manualHardwarePlacement' => %w[hardwarePlacementId],
          'openingProfile' => %w[openingProfileId boundary],
          # #1429 slice A: el miembro rígido que declara anfitrión externo nombra
          # el ensamble y el miembro cuya receta taladró la pieza.
          'assemblyMemberHost' => %w[assemblyInstanceId memberId]
        }.freeze

        PROVENANCE_ALLOWED_KEYS = {
          'relationship' => %w[sourceKind relationshipId catalogRuleId familyId
                               recipeRevision technicalProfileId technicalProfileRevision],
          'manualHardwarePlacement' => %w[sourceKind hardwarePlacementId],
          'openingProfile' => %w[sourceKind openingProfileId boundary],
          'assemblyMemberHost' => %w[sourceKind assemblyInstanceId memberId]
        }.freeze

        def provenance(raw, context)
          raise AuthoringResolveContract::ContractError, "Provenance inválida en #{context}" unless raw.is_a?(Hash)

          source_kind = raw['sourceKind']
          unless PROVENANCE_SOURCE_KINDS.include?(source_kind)
            raise AuthoringResolveContract::ContractError,
                  "Provenance con sourceKind desconocido en #{context}: #{source_kind.inspect}"
          end

          missing = PROVENANCE_REQUIRED_KEYS[source_kind].find do |key|
            !(raw[key].is_a?(String) && !raw[key].empty?)
          end
          if missing
            raise AuthoringResolveContract::ContractError,
                  "Provenance #{source_kind} sin #{missing} en #{context}"
          end

          allowed = PROVENANCE_ALLOWED_KEYS[source_kind]
          unless (raw.keys - allowed).empty? && (raw.keys - PROVENANCE_KEYS).empty?
            raise AuthoringResolveContract::ContractError,
                  "Provenance ambigua en #{context}: #{(raw.keys - allowed).inspect}"
          end

          raw
        end

        def holes(raw, context)
          raise AuthoringResolveContract::ContractError, "Hoyos inválidos en #{context}" unless raw.is_a?(Array)

          raw.map do |hole|
            unless hole.is_a?(Hash) && hole.keys.sort == HOLE_KEYS.sort &&
                   hole['face'].is_a?(String) && HOLE_FACES.include?(hole['face']) &&
                   hole['type'].is_a?(String) && !hole['type'].empty? &&
                   %w[xMm yMm].all? { |key| finite_number?(hole[key]) && hole[key] >= 0 } &&
                   %w[diameterMm depthMm].all? { |key| finite_number?(hole[key]) && hole[key].positive? }
              raise AuthoringResolveContract::ContractError, "Hoyo con campos inválidos en #{context}"
            end

            hole
          end
        end

        def derived_placements(raw)
          raise AuthoringResolveContract::ContractError, 'Placements derivados inválidos' unless raw.is_a?(Array)

          parsed = raw.map do |placement|
            unless placement.is_a?(Hash) && placement['derivedHardwarePlacementId'].is_a?(String) &&
                   !placement['derivedHardwarePlacementId'].empty? &&
                   placement['hostComponentInstanceId'].is_a?(String) &&
                   !placement['hostComponentInstanceId'].empty?
              raise AuthoringResolveContract::ContractError, 'Placement derivado inválido'
            end

            provenance(placement['provenance'], placement['derivedHardwarePlacementId'])

            placement
          end
          AuthoringResolveContract.ensure_unique!(
            parsed.map { |placement| placement['derivedHardwarePlacementId'] },
            'derivedHardwarePlacementId'
          )
          parsed
        end

        def finite_number?(value)
          value.is_a?(Numeric) && value.to_f.finite?
        end
      end

      # Structured issue parsing against the closed stable code set — the
      # same set packages/domain and the Go gateway enforce (one contract).
      module AuthoringIssueParsing
        # Structured issue parsing against the closed stable code set — the
        # same set packages/domain and the Go gateway enforce (one contract).
        # %w[] no soporta comentarios adentro: cada palabra de un comentario
        # sería un elemento basura del array — los comentarios viven arriba.
        ISSUE_CODES = %w[
          SCHEMA_ID_MISMATCH SCHEMA_VERSION_UNSUPPORTED
          REQUEST_INVALID PAYLOAD_TOO_LARGE QUERY_PARAMETERS_UNSUPPORTED
          METHOD_NOT_ALLOWED AUTHENTICATION_REQUIRED ACCESS_FORBIDDEN
          CONTENT_TYPE_UNSUPPORTED CATALOG_REFERENCE_MISSING CATALOG_REVISION_STALE
          PARAMETER_INVALID PARAMETER_UNKNOWN PARAMETER_REQUIRED
          PARAMETER_TYPE_INVALID PARAMETER_OUT_OF_RANGE PARAMETER_STEP_INVALID
          PARAMETER_ENUM_INVALID PARAMETER_STRING_TOO_LONG PARAMETER_DEFINITION_INVALID
          PARAMETER_BINDING_CONFLICT MATERIAL_CHOICE_INVALID RESOLVE_GEOMETRY_INVALID
          OCCURRENCE_UNKNOWN_TEMPLATE OCCURRENCE_DUPLICATE_ID OCCURRENCE_COUNT_UNSUPPORTED
          SNAPSHOT_INCOMPLETE TRANSFORM_INVALID RELATIONSHIP_INVALID
          RELATIONSHIP_ORPHANED JOINERY_SYSTEM_UNSUPPORTED HARDWARE_HOST_INVALID
          HARDWARE_REFERENCE_INVALID HARDWARE_PLACEMENT_INVALID HARDWARE_DERIVED_EDIT
          HARDWARE_INCOMPATIBLE DRILLING_CONFLICT CONTACT_FACE_REQUIRED
          CONTACT_REQUIRED_MISSING CONTACT_AMBIGUOUS CONTACT_IDENTITY_INVALID
          CONTACT_PARTICIPANT_MISSING CONTACT_FRAME_INVALID CONTACT_FACE_INCOMPATIBLE
          CONTACT_NO_OVERLAP STATION_PATTERN_INVALID STATION_CONTACT_UNKNOWN
          STATION_CONTACT_AMBIGUOUS STATION_SPEC_MISSING STATION_SPEC_AMBIGUOUS
          STATION_COUNT_INVALID STATION_MARGIN_INVALID STATION_FRAME_INVALID
          STATION_SPAN_INVALID STATION_PARTICIPANT_INVALID STATION_POINT_INVALID
          STATION_FAMILY_COLLISION TECHNICAL_PROFILE_REQUIRED TECHNICAL_PROFILE_INVALID
          TECHNICAL_PROFILE_INCOMPATIBLE OPERATION_CONTACT_UNKNOWN OPERATION_CONTACT_AMBIGUOUS
          OPERATION_RECIPE_REQUIRED OPERATION_RECIPE_AMBIGUOUS OPERATION_PLAN_INVALID
          OPERATION_IDENTITY_INVALID OPERATION_PARTICIPANT_INVALID OPERATION_PARTICIPANT_RULE_MISSING
          OPERATION_RECIPE_INVALID OPERATION_RULE_INVALID OPERATION_GEOMETRY_INVALID
          OPERATION_GEOMETRY_DUPLICATE OPERATION_ID_AMBIGUOUS MEMBER_HOST_PLACEMENT_MISSING
          MEMBER_HOST_PROFILE_REQUIRED MEMBER_HOST_BASIS_UNSUPPORTED CONNECTION_FACE_INVALID
          MEMBER_HOST_HAND_MIRROR_REQUIRES_DIMENSIONS MEMBER_HOST_HAND_MIRROR_UNSUPPORTED_KIND
          FACTORY_POLICY_INVALID LIBRARY_RELEASE_UNAVAILABLE LIBRARY_DRAFT_FORBIDDEN
          DESIGN_UNKNOWN FURNITURE_INSTANCE_UNKNOWN GRIP_SNAPSHOT_INVALID OPENING_PROFILE_UNKNOWN
          OPENING_OVERHANG_RULE_UNAVAILABLE
          OPENING_BODY_MODIFIER_CONFLICT OPENING_BODY_MODIFIER_INVALID
          OPENING_BODY_MODIFIER_PLACEMENT_INVALID OPENING_BOM_BODY_CONTEXT_MISSING
          OPENING_BOM_INVALID
          OPENING_BOUNDARY_DUPLICATE OPENING_BOUNDARY_INVALID
          OPENING_BOUNDARY_UNKNOWN_ZONE OPENING_FURNITURE_TYPE_UNKNOWN
          OPENING_LAYOUT_INVALID OPENING_OVERHANG_EVIDENCE_PENDING
          OPENING_PLACEMENT_INCOMPATIBLE OPENING_PLACEMENT_RESTRICTED
          OPENING_PROFILE_DATASHEET_PENDING OPENING_PROFILE_NOT_APPLICABLE
          OPENING_PROFILE_NOT_CURATED OPENING_PROFILE_REQUIRED
          OPENING_STACKED_FRONTS_UNSUPPORTED
          OPENING_SYSTEM_UNAVAILABLE OPENING_SYSTEM_UNKNOWN
          ACCESSORY_CHOICE_REQUIRED
          HINGE_ON_OBSTACLE
        ].freeze
        ISSUE_SEVERITIES = %w[error warning info].freeze
        ISSUE_KEYS = %w[code message severity entityId path remediation details].freeze

        module_function

        def issues(raw)
          raise AuthoringResolveContract::ContractError, 'Issues de resolve inválidos' unless raw.is_a?(Array)

          raw.map do |issue|
            unless issue.is_a?(Hash) && issue['code'].is_a?(String) && ISSUE_CODES.include?(issue['code'])
              raise AuthoringResolveContract::ContractError, 'Issue de resolve sin código estable conocido'
            end
            unless (issue.keys - ISSUE_KEYS).empty?
              raise AuthoringResolveContract::ContractError, "Issue #{issue['code']} con campos desconocidos"
            end

            unless ISSUE_SEVERITIES.include?(issue['severity']) &&
                   issue['message'].is_a?(String) && !issue['message'].empty?
              raise AuthoringResolveContract::ContractError, "Issue #{issue['code']} con severidad desconocida"
            end

            validate_details!(issue['details'], issue['code']) if issue.key?('details')

            AuthoringResolveIssue.new(issue)
          end
        end

        def validate_details!(details, code)
          unless details.is_a?(Hash) && details.length <= 32 &&
                 details.keys.all? { |key| key.is_a?(String) && !key.empty? && key.length <= 64 }
            raise AuthoringResolveContract::ContractError, "Issue #{code} con details inválidos"
          end

          details.each do |key, value|
            next if valid_detail_value?(key, value)

            raise AuthoringResolveContract::ContractError, "Issue #{code} con detail #{key} inválido"
          end
        end

        def valid_detail_value?(key, value)
          case key
          when 'allowedOptions'
            value.is_a?(Array) && value.length <= 64 &&
              value.all? { |option| option.is_a?(String) && option.length <= 128 }
          when 'integer'
            [true, false].include?(value)
          when 'min', 'max', 'step', 'maxLength', 'expectedCount', 'receivedCount'
            value.is_a?(Numeric) && value.to_f.finite?
          else
            scalar_detail?(value)
          end
        end

        def scalar_detail?(value)
          value.nil? || value == true || value == false ||
            (value.is_a?(Numeric) && value.to_f.finite?) ||
            (value.is_a?(String) && value.length <= 129)
        end
      end

      module AuthoringSnapshotValues
        module_function

        def valid_identity?(hash, *keys)
          return false unless hash.is_a?(Hash) && !drifted_v1_fields?(hash)

          keys.all? { |key| non_empty_string?(hash[key]) } ||
            raise(AuthoringResolveContract::ContractError,
                  "Campos fuera del contrato v1 en #{hash['hardwarePlacementId'] || hash['componentInstanceId']}")
        end

        def valid_anchor?(anchor, component_ids)
          anchor.is_a?(Hash) &&
            anchor.keys.all? { |key| AuthoringSnapshotParsing::ANCHOR_KEYS.include?(key) } &&
            AuthoringSnapshotParsing::ANCHOR_REQUIRED_KEYS.all? { |key| anchor.key?(key) } &&
            non_empty_string?(anchor['componentInstanceId']) && non_empty_string?(anchor['role']) &&
            (!anchor.key?('face') || AuthoringSnapshotParsing::ANCHOR_FACES.include?(anchor['face'])) &&
            (!anchor.key?('reference') || non_empty_string?(anchor['reference'])) &&
            component_ids.include?(anchor['componentInstanceId'])
        end

        def validate_scalar_map(raw, context)
          return if valid_scalar_map?(raw)

          raise AuthoringResolveContract::ContractError, "#{context} del snapshot normalizado inválidos"
        end

        def valid_scalar_map?(raw)
          raw.is_a?(Hash) && raw.all? { |key, value| non_empty_string?(key) && scalar_value?(value) }
        end

        def validate_material_choices(raw)
          return if raw.is_a?(Hash) && raw.all? { |key, value| non_empty_string?(key) && non_empty_string?(value) }

          raise AuthoringResolveContract::ContractError, 'materialChoices del snapshot normalizado inválidos'
        end

        def valid_offsets?(offsets)
          offsets.is_a?(Array) && offsets.length == 2 && offsets.all? { |value| finite_number?(value) }
        end

        # rotationDeg (#668 F6): optional per-axis board-frame Euler in degrees.
        # Only {x,y,z} keys, each a finite number — anything else fails closed.
        def valid_rotation_deg?(rotation)
          rotation.is_a?(Hash) &&
            rotation.keys.all? { |key| %w[x y z].include?(key) } &&
            rotation.values.all? { |value| finite_number?(value) }
        end

        def finite_number?(value)
          value.is_a?(Numeric) && value.to_f.finite?
        end

        # A loose board part belongs to its furniture and has no component in
        # the library: the server omits the reference.
        def valid_catalog_reference?(component)
          !component.key?('catalogComponentId') ||
            non_empty_string?(component['catalogComponentId'])
        end

        def non_empty_string?(value)
          value.is_a?(String) && !value.empty?
        end

        def scalar_value?(value)
          value.is_a?(String) || value == true || value == false || finite_number?(value)
        end

        # v1 fields that have not entered the contract yet: an apparent
        # capability (a field the resolver ignores) is rejected, never
        # silently dropped. rotationDeg IS part of v1 (#668 F6): it is
        # validated per-placement in AuthoringSnapshotParsing.
        def drifted_v1_fields?(placement)
          placement.key?('handedness')
        end

        def validate_relationship(relationship, component_ids)
          valid = relationship.is_a?(Hash) &&
                  relationship.keys.all? { |key| AuthoringSnapshotParsing::RELATIONSHIP_KEYS.include?(key) } &&
                  non_empty_string?(relationship['relationshipId']) && non_empty_string?(relationship['kind']) &&
                  valid_anchor?(relationship['source'], component_ids) && valid_targets?(relationship, component_ids)
          valid &&= valid_relationship_fields?(relationship)
          valid &&= AuthoringRecipeValidation.valid?(relationship)
          raise AuthoringResolveContract::ContractError, 'Relationship del snapshot normalizado inválida' unless valid

          targets = relationship['targets'].map { |target| [target['componentInstanceId'], target['role']] }
          AuthoringResolveContract.ensure_unique!(targets, "target de #{relationship['relationshipId']}")
        end

        def valid_relationship_fields?(relationship)
          (!relationship.key?('joinerySystemId') || non_empty_string?(relationship['joinerySystemId'])) &&
            (!relationship.key?('parameters') || valid_scalar_map?(relationship['parameters'])) &&
            (!relationship.key?('families') || valid_families?(relationship['families']))
        end

        def valid_families?(families)
          return false unless families.is_a?(Array) && !families.empty?

          ids = families.map do |family|
            return false if family.is_a?(Hash) && !valid_family?(family)

            family.is_a?(Hash) ? family['familyId'] : nil
          end
          ids.uniq.length == ids.length
        end

        def valid_family?(family)
          unless family.keys.all? { |key| AuthoringSnapshotParsing::RELATIONSHIP_FAMILY_KEYS.include?(key) }
            return false
          end

          non_empty_string?(family['familyId']) && family['count'].is_a?(Integer) && family['count'] >= 2 &&
            (!family.key?('startMarginMm') || finite_nonnegative_number?(family['startMarginMm'])) &&
            (!family.key?('endMarginMm') || finite_nonnegative_number?(family['endMarginMm']))
        end

        def finite_nonnegative_number?(value)
          value.is_a?(Numeric) && value.finite? && value >= 0
        end

        def valid_targets?(relationship, component_ids)
          relationship['targets'].is_a?(Array) && !relationship['targets'].empty? &&
            relationship['targets'].all? { |anchor| valid_anchor?(anchor, component_ids) }
        end
      end

      # J2-B (#874 / #1056): versioned per-contact recipes on fixed-shelf-side
      # and back-panel relationships; every contactId is one of the relationship's
      # own contacts, coverage is complete, and each rule carries full versioned
      # technical identity (including optional stationMode center). An empty
      # array is "no recipes" (the honest terminal), matching the TS/Go wire gates.
      module AuthoringRecipeValidation
        RECIPE_RELATIONSHIP_KINDS = %w[fixed-shelf-side back-panel].freeze
        RECIPE_KEYS = %w[
          contactId recipeId recipeRevision technicalProfileId technicalProfileRevision rules
        ].freeze
        RECIPE_RULE_KEYS = %w[
          ruleId ruleRevision participantRole operationRole entryFace offsetMm axis diameterMm depthMm stationMode
        ].freeze
        STATION_MODES = %w[all center].freeze

        module_function

        def valid?(relationship)
          return true unless relationship.key?('recipes')
          return false unless relationship['recipes'].is_a?(Array)

          recipes = relationship['recipes']
          return true if recipes.empty?
          return false unless RECIPE_RELATIONSHIP_KINDS.include?(relationship['kind'])
          return false if relationship['families'].is_a?(Array) && !relationship['families'].empty?

          contact_ids = relationship['targets'].map do |target|
            "#{relationship['relationshipId']}:#{target['componentInstanceId']}"
          end
          return false unless recipes.all? { |recipe| valid_recipe?(recipe, contact_ids) }

          seen = recipes.map { |recipe| recipe['contactId'] }
          seen.uniq.length == seen.length && contact_ids.all? { |contact_id| seen.include?(contact_id) }
        end

        def valid_recipe?(recipe, contact_ids)
          valid_recipe_identity?(recipe, contact_ids) && valid_recipe_rules?(recipe['rules'])
        end

        def valid_recipe_identity?(recipe, contact_ids)
          recipe.is_a?(Hash) &&
            recipe.keys.all? { |key| RECIPE_KEYS.include?(key) } &&
            recipe['contactId'].is_a?(String) && contact_ids.include?(recipe['contactId']) &&
            AuthoringSnapshotValues.non_empty_string?(recipe['recipeId']) &&
            AuthoringSnapshotValues.non_empty_string?(recipe['recipeRevision']) &&
            AuthoringSnapshotValues.non_empty_string?(recipe['technicalProfileId']) &&
            AuthoringSnapshotValues.non_empty_string?(recipe['technicalProfileRevision'])
        end

        def valid_recipe_rules?(rules)
          rules.is_a?(Array) && !rules.empty? &&
            rules.map { |rule| rule['participantRole'] }.uniq.sort == %w[A B] &&
            rules.map { |rule| rule['ruleId'] }.uniq.length == rules.length &&
            rules.all? { |rule| valid_recipe_rule?(rule) }
        end

        def valid_recipe_rule?(rule)
          rule.is_a?(Hash) &&
            rule.keys.all? { |key| RECIPE_RULE_KEYS.include?(key) } &&
            AuthoringSnapshotValues.non_empty_string?(rule['ruleId']) &&
            AuthoringSnapshotValues.non_empty_string?(rule['ruleRevision']) &&
            AuthoringSnapshotValues.non_empty_string?(rule['operationRole']) &&
            %w[A B].include?(rule['participantRole']) &&
            AuthoringSnapshotParsing::ANCHOR_FACES.include?(rule['entryFace']) &&
            finite_vec3?(rule['offsetMm']) && unit_vec3?(rule['axis']) &&
            positive_number?(rule['diameterMm']) && positive_number?(rule['depthMm']) &&
            (!rule.key?('stationMode') || STATION_MODES.include?(rule['stationMode']))
        end

        def finite_vec3?(value)
          value.is_a?(Array) && value.length == 3 && value.all? { |item| AuthoringSnapshotValues.finite_number?(item) }
        end

        def unit_vec3?(value)
          finite_vec3?(value) &&
            (((value[0] * value[0]) + (value[1] * value[1]) + (value[2] * value[2])) - 1).abs <= 1e-6
        end

        def positive_number?(value)
          AuthoringSnapshotValues.finite_number?(value) && value.to_f.positive?
        end
      end

      # Deep validation of the normalized authoring snapshot — the ONLY echo
      # the next request may use. Every echoed occurrence/placement is
      # validated so a corrupt echo can never seed the next authoring
      # request; resolved layout/machining may never re-enter it as
      # authoring truth.
      module AuthoringSnapshotParsing
        ANCHOR_FACES = %w[front back left right top bottom].freeze
        COMPONENT_KEYS = %w[componentInstanceId componentDefinitionId catalogComponentId role transform].freeze
        PLACEMENT_REQUIRED_KEYS = %w[hardwarePlacementId catalogHardwareId hostComponentInstanceId
                                     anchorFace offsetMm].freeze
        PLACEMENT_KEYS = (PLACEMENT_REQUIRED_KEYS + %w[placementKind rotationDeg]).freeze
        PLACEMENT_KINDS = %w[manual derived].freeze
        RELATIONSHIP_KEYS = %w[relationshipId kind source targets joinerySystemId parameters families recipes].freeze
        RELATIONSHIP_FAMILY_KEYS = %w[familyId count startMarginMm endMarginMm].freeze
        ANCHOR_KEYS = %w[componentInstanceId role face reference].freeze
        ANCHOR_REQUIRED_KEYS = %w[componentInstanceId role].freeze

        module_function

        def parse(raw)
          raise AuthoringResolveContract::ContractError, 'Snapshot normalizado inválido' unless raw.is_a?(Hash)

          %w[parameters materialChoices components relationships hardwarePlacements].each do |key|
            raise AuthoringResolveContract::ContractError, "Snapshot normalizado sin #{key}" unless raw.key?(key)
          end
          AuthoringSnapshotValues.validate_scalar_map(raw['parameters'], 'parameters')
          AuthoringSnapshotValues.validate_material_choices(raw['materialChoices'])
          component_ids = validate_components(raw['components'])
          validate_relationships(raw['relationships'], component_ids)
          validate_placements(raw['hardwarePlacements'], component_ids)
          raw
        end

        def validate_components(components)
          unless components.is_a?(Array) && !components.empty?
            raise AuthoringResolveContract::ContractError, 'Snapshot normalizado sin ocurrencias'
          end

          components.each do |component|
            unless AuthoringSnapshotValues.valid_identity?(component, 'componentInstanceId', 'componentDefinitionId')
              raise AuthoringResolveContract::ContractError, 'Ocurrencia del snapshot normalizado sin identidad estable'
            end
            unless component.keys.all? { |key| COMPONENT_KEYS.include?(key) } &&
                   AuthoringSnapshotValues.non_empty_string?(component['role']) &&
                   AuthoringSnapshotValues.valid_catalog_reference?(component)
              raise AuthoringResolveContract::ContractError, 'Ocurrencia del snapshot normalizado inválida'
            end

            transform = component['transform']
            next unless transform

            validate_transform(transform, component['componentInstanceId'])
          end
          ids = components.map { |component| component['componentInstanceId'] }
          AuthoringResolveContract.ensure_unique!(ids, 'componentInstanceId')
          ids
        end

        def validate_transform(transform, context)
          return if transform.is_a?(Hash) && transform.keys.sort == %w[frame translationMm].sort &&
                    transform['frame'] == 'assembly' && transform['translationMm'].is_a?(Array) &&
                    transform['translationMm'].length == 3 &&
                    transform['translationMm'].all? { |value| AuthoringSnapshotValues.finite_number?(value) }

          raise AuthoringResolveContract::ContractError, "Transform inválida en #{context}"
        end

        def validate_placements(placements, component_ids)
          unless placements.is_a?(Array)
            raise AuthoringResolveContract::ContractError,
                  'Placements del snapshot normalizado inválidos'
          end

          placements.each do |placement|
            validate_placement(placement, component_ids)
          end
          AuthoringResolveContract.ensure_unique!(
            placements.map { |placement| placement['hardwarePlacementId'] }, 'hardwarePlacementId'
          )
        end

        def validate_placement(placement, component_ids)
          unless AuthoringSnapshotValues.valid_identity?(placement, 'hardwarePlacementId', 'catalogHardwareId',
                                                         'hostComponentInstanceId')
            raise AuthoringResolveContract::ContractError, 'Placement del snapshot normalizado sin identidad estable'
          end

          id = placement['hardwarePlacementId']
          unless (placement.keys - PLACEMENT_KEYS).empty? &&
                 (PLACEMENT_REQUIRED_KEYS - placement.keys).empty? &&
                 component_ids.include?(placement['hostComponentInstanceId'])
            raise AuthoringResolveContract::ContractError, "Placement #{id} con host o campos inválidos"
          end
          if placement.key?('placementKind') && !PLACEMENT_KINDS.include?(placement['placementKind'])
            raise AuthoringResolveContract::ContractError, "Placement #{id} con placementKind desconocido"
          end
          unless ANCHOR_FACES.include?(placement['anchorFace'])
            raise AuthoringResolveContract::ContractError, "Placement #{id} con anchorFace desconocida"
          end
          unless AuthoringSnapshotValues.valid_offsets?(placement['offsetMm'])
            raise AuthoringResolveContract::ContractError, "Placement #{id} con offsetMm inválido"
          end
          return unless placement.key?('rotationDeg')
          return if AuthoringSnapshotValues.valid_rotation_deg?(placement['rotationDeg'])

          raise AuthoringResolveContract::ContractError, "Placement #{id} con rotationDeg inválido"
        end

        def validate_relationships(relationships, component_ids)
          unless relationships.is_a?(Array)
            raise AuthoringResolveContract::ContractError, 'Relationships del snapshot normalizado inválidas'
          end

          relationships.each do |relationship|
            AuthoringSnapshotValues.validate_relationship(relationship, component_ids)
          end
          AuthoringResolveContract.ensure_unique!(
            relationships.map { |relationship| relationship['relationshipId'] }, 'relationshipId'
          )
        end
      end

      module AuthoringResolvedCoherence
        module_function

        def validate!(snapshot, layout, operations, derived_placements)
          snapshot_components = snapshot['components'].to_h do |component|
            [component['componentInstanceId'], component]
          end
          layout_components = validate_components(snapshot_components, layout)
          manual_ids = validate_manual_placements(snapshot, layout)
          validate_hosts!(snapshot_components.keys, layout, operations, derived_placements)
          validate_provenance!(snapshot, manual_ids, operations, derived_placements)
          layout_components
        end

        def validate_components(snapshot_components, layout)
          AuthoringResolveContract.ensure_unique!(layout.boards.map(&:component_instance_id),
                                                  'componentInstanceId del layout')
          layout_components = layout.boards.to_h { |board| [board.component_instance_id, board] }
          unless snapshot_components.keys.sort == layout_components.keys.sort
            raise AuthoringResolveContract::ContractError, 'IDs del layout no coinciden con el snapshot normalizado'
          end

          snapshot_components.each do |id, component|
            board = layout_components.fetch(id)
            if board.component_definition_id == component['componentDefinitionId'] && board.role == component['role']
              next
            end

            raise AuthoringResolveContract::ContractError, "Identidad del layout incoherente para #{id}"
          end
          layout_components
        end

        def validate_manual_placements(snapshot, layout)
          AuthoringResolveContract.ensure_unique!(layout.hardware.map(&:placement_id), 'placementId del layout')
          manual_snapshot = snapshot['hardwarePlacements'].to_h do |placement|
            [placement['hardwarePlacementId'], placement]
          end
          manual_layout = layout.hardware.select { |placement| placement.placement_kind == 'manual' }
                                .to_h { |placement| [placement.placement_id, placement] }
          # layout.hardware is a VISUAL projection. Cost-only hardware with
          # no valid preview remains semantic/manufacturing truth in the
          # normalized snapshot and fingerprint but deliberately renders
          # nothing. Every rendered manual placement must therefore be a
          # coherent subset of the authoritative semantic placements; the
          # reverse inclusion would reject valid cost-only hardware.
          manual_layout.each do |id, resolved|
            placement = manual_snapshot[id]
            unless placement
              raise AuthoringResolveContract::ContractError,
                    "Placement manual visual #{id} no existe en el snapshot normalizado"
            end
            next if resolved.hardware_id == placement['catalogHardwareId'] &&
                    resolved.host_component_instance_id == placement['hostComponentInstanceId']

            raise AuthoringResolveContract::ContractError, "Placement manual del layout incoherente para #{id}"
          end
          manual_snapshot.keys
        end

        def validate_hosts!(known_ids, layout, operations, derived_placements)
          hosts = layout.hardware.map(&:host_component_instance_id) + operations.map(&:host_component_instance_id) +
                  derived_placements.map { |placement| placement['hostComponentInstanceId'] }
          return if hosts.compact.all? { |host| known_ids.include?(host) }

          raise AuthoringResolveContract::ContractError,
                'Resultado resuelto referencia un host fuera del snapshot normalizado'
        end

        def validate_provenance!(snapshot, manual_ids, operations, derived_placements)
          relationship_ids = snapshot['relationships'].map { |relationship| relationship['relationshipId'] }
          sources = operations.map(&:provenance) + derived_placements.map { |placement| placement['provenance'] }
          valid = sources.all? do |source|
            case source['sourceKind']
            when 'relationship' then relationship_ids.include?(source['relationshipId'])
            when 'manualHardwarePlacement' then manual_ids.include?(source['hardwarePlacementId'])
            when 'openingProfile'
              # #1302/§13.3: routing truth is DESIGN-level (the pinned opening
              # profile catalog), not furniture-snapshot truth — there is no
              # snapshot row to join; the wire parse already validated shape.
              source['openingProfileId'].is_a?(String) && !source['openingProfileId'].empty?
            else false
            end
          end
          return if valid

          raise AuthoringResolveContract::ContractError,
                'Provenance resuelta no corresponde al snapshot normalizado'
        end
      end

      module AuthoringResolveCorrelation
        KEYS = %w[responseMessageId inReplyToMessageId idempotencyKey].freeze
        UNCORRELATED_REJECTION_CODES = %w[
          QUERY_PARAMETERS_UNSUPPORTED
          METHOD_NOT_ALLOWED
          CONTENT_TYPE_UNSUPPORTED
        ].freeze

        module_function

        def parse(body, expected_request:, issues:)
          values = KEYS.to_h { |key| [key, body[key]] }
          non_empty = values.values.count { |value| value.is_a?(String) && !value.empty? }
          return uncorrelated_rejection(body, issues) if non_empty.zero?

          unless non_empty == KEYS.length
            raise AuthoringResolveContract::ContractError,
                  'Correlación incompleta: la respuesta no se procesa sin ella'
          end
          unless values['responseMessageId'] == "resolve-#{values['inReplyToMessageId']}"
            raise AuthoringResolveContract::ContractError, 'responseMessageId no corresponde al request respondido'
          end
          unless expected_request.is_a?(Hash) &&
                 values['inReplyToMessageId'] == expected_request['messageId'] &&
                 values['idempotencyKey'] == expected_request['idempotencyKey']
            raise AuthoringResolveContract::ContractError,
                  'Correlación de respuesta no coincide con el request enviado'
          end
          values
        end

        def uncorrelated_rejection(body, issues)
          codes = issues.map(&:code)
          return {} if body['status'] == 'rejected' &&
                       codes.intersect?(UNCORRELATED_REJECTION_CODES)

          raise AuthoringResolveContract::ContractError,
                'Correlación ausente fuera de un rechazo de transporte previo al body'
        end
      end

      # Versioned rich authoring resolve contract (#477): parses the
      # granete.sketchup-authoring-resolve.v1 response envelope fail-closed.
      # Unknown schema/contract, ambiguous provenance or a missing layout on
      # an accepted resolve raise ContractError before any host mutation.
      module AuthoringResolveContract
        SUPPORTED_SCHEMA_ID = 'granete.sketchup-authoring-resolve.v1'
        SUPPORTED_SCHEMA_NAME = 'granete.sketchup-authoring-resolve'
        SUPPORTED_SCHEMA_VERSION = '1.0'
        SUPPORTED_RESOLVE_CONTRACT = 'granete.sketchup-authoring-resolve.v1'
        class ContractError < AuthoringResolveError; end

        module_function

        # Parses and validates a resolve response envelope. Raises
        # ContractError (an AuthoringResolveError) on any violation; a
        # rejected envelope parses into a result with issues so callers can
        # branch on codes.
        def parse!(body, expected_request: nil)
          raise ContractError, 'Respuesta de resolve de autoría inválida' unless body.is_a?(Hash)

          schema_id = body['schemaId']
          unless schema_id == SUPPORTED_SCHEMA_ID &&
                 body['schemaName'] == SUPPORTED_SCHEMA_NAME &&
                 body['schemaVersion'] == SUPPORTED_SCHEMA_VERSION
            raise ContractError,
                  "Schema de resolve no soportado: #{schema_id.inspect}/" \
                  "#{body['schemaName'].inspect}/#{body['schemaVersion'].inspect} " \
                  "(esta extensión entiende #{SUPPORTED_SCHEMA_ID} " \
                  "#{SUPPORTED_SCHEMA_NAME} #{SUPPORTED_SCHEMA_VERSION}). " \
                  'Actualizá la extensión; el resolve no se interpreta desde una versión desconocida.'
          end
          resolve_contract = body['resolveContract']
          unless resolve_contract == SUPPORTED_RESOLVE_CONTRACT
            raise ContractError,
                  "Contrato de resolve no soportado: #{resolve_contract.inspect} " \
                  "(esta extensión entiende #{SUPPORTED_RESOLVE_CONTRACT})"
          end

          issues = AuthoringIssueParsing.issues(body['issues'])
          case body['status']
          when 'rejected'
            rejected_result(body, issues, expected_request)
          when 'accepted'
            accepted_result(body, issues, expected_request)
          else
            raise ContractError, "Estado de resolve desconocido: #{body['status'].inspect}"
          end
        end

        FINGERPRINT_PATTERN = /\Asha256-[0-9a-f]{64}\z/

        def fingerprint(raw)
          unless raw.is_a?(String) &&
                 FINGERPRINT_PATTERN.match?(raw)
            raise AuthoringResolveContract::ContractError,
                  'Fingerprint de manufacturing inválido'
          end

          raw
        end

        def rejected_result(body, issues, expected_request)
          raise ContractError, 'Resolve rechazado sin issues estructurados' if issues.empty?
          raise ContractError, 'Resolve rechazado no puede incluir resultado parcial' if body.key?('resolved')

          AuthoringResolveResult.new(status: 'rejected', issues: issues,
                                     correlation: AuthoringResolveCorrelation.parse(
                                       body, expected_request: expected_request, issues: issues
                                     ))
        end

        def accepted_result(body, issues, expected_request)
          resolved = body['resolved']
          unless resolved.is_a?(Hash) && resolved['layout'].is_a?(Hash)
            raise ContractError, 'Resolve aceptado sin layout resuelto'
          end

          machining = resolved['machining']
          raise ContractError, 'Resolve aceptado sin sección de machining' unless machining.is_a?(Hash)

          revision = body['catalogRevision']
          unless revision.is_a?(String) && !revision.empty?
            raise ContractError, 'Resolve aceptado sin revisión de catálogo pineada'
          end

          snapshot = AuthoringSnapshotParsing.parse(body['normalizedSnapshot'])
          preflight_issues, preflight_status = preflight(resolved['preflight'])
          layout = LayoutContract.parse!(resolved['layout'])
          operations = AuthoringResolveWireParsing.operations(machining['operations'])
          derived_placements = AuthoringResolveWireParsing.derived_placements(
            machining['derivedHardwarePlacements']
          )
          AuthoringResolvedCoherence.validate!(snapshot, layout, operations, derived_placements)

          AuthoringResolveResult.new(
            status: 'accepted', issues: issues, layout: layout,
            machining: {
              operations: operations,
              derived_hardware_placements: derived_placements,
              manufacturing_fingerprint: fingerprint(machining['manufacturingFingerprint'])
            },
            catalog_revision: revision,
            correlation: AuthoringResolveCorrelation.parse(
              body, expected_request: expected_request, issues: issues
            ),
            normalized_snapshot: snapshot,
            preflight_status: preflight_status, preflight_issues: preflight_issues
          )
        end

        # Returns [issues, status] of the authoritative preflight subset (#466).
        def preflight(raw)
          unless raw.is_a?(Hash) && raw['scope'] == 'authoring-resolve-subset' &&
                 %w[clear blocked].include?(raw['status']) &&
                 raw['preflightContract'] == 'granete.manufacturing-preflight.v1'
            raise ContractError, 'Preflight de resolve ausente o no soportado'
          end

          [AuthoringIssueParsing.issues(raw['issues']), raw['status']]
        end

        def ensure_unique!(values, context)
          return if values.length == values.uniq.length

          raise ContractError, "IDs duplicados en #{context}"
        end
      end

      # Request envelope builder: authoring intent (occurrences/
      # relationships/hardware placements) rides the body — the transport
      # never accepts query parameters for it.
      module AuthoringResolveRequest
        module_function

        # Builds the deterministic request envelope. Authoring intent
        # (occurrences/relationships/hardware placements) rides the body;
        # the transport never accepts query parameters for it.
        def build_request(message_id:, idempotency_key:, furniture:, source: {})
          default_version = if defined?(Granete::SketchUpExtension::EXTENSION_VERSION)
                              Granete::SketchUpExtension::EXTENSION_VERSION
                            else
                              '0.1.0'
                            end
          {
            'schemaId' => AuthoringResolveContract::SUPPORTED_SCHEMA_ID,
            'schemaName' => 'granete.sketchup-authoring-resolve',
            'schemaVersion' => '1.0',
            'messageId' => message_id,
            'idempotencyKey' => idempotency_key,
            'sentAt' => Time.now.utc.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'source' => {
              'client' => 'granete-for-sketchup',
              'clientVersion' => source.fetch(:client_version, default_version),
              'host' => 'sketchup',
              'hostVersion' => source.fetch(:host_version, 'unknown')
            },
            'units' => { 'length' => 'mm', 'angle' => 'deg', 'precisionMm' => 0.01 },
            'coordinateSystem' => {
              'handedness' => 'right', 'upAxis' => 'z',
              'projectFrameId' => source.fetch(:project_frame_id, 'granete-project')
            },
            'furniture' => furniture
          }
        end
      end

      # Transport mapping for the resolve endpoint: HTTP status → parsed
      # result or structured error. Kept next to the contract so providers
      # stay thin and never interpret response bodies themselves.
      module AuthoringResolveTransport
        module_function

        def interpret(response, expected_request: nil, logger: nil)
          case response['status']
          when 200
            AuthoringResolveContract.parse!(response['body'], expected_request: expected_request)
          when 400, 404, 405, 413, 415, 422
            result = AuthoringResolveContract.parse!(response['body'], expected_request: expected_request)
            first = result.issues.first
            raise AuthoringResolveError.new(
              "La autoría fue rechazada (#{first&.code}): #{first&.message}",
              status: response['status'], issues: result.issues
            )
          when 401
            logger&.info('authoring_resolve_session_invalid')
            raise AuthoringResolveError.new('Sesión inválida o expirada', status: 401)
          when 403
            raise forbidden_error(response, expected_request, logger)
          else
            logger&.info('authoring_resolve_remote_unavailable', status: response['status'])
            raise AuthoringResolveError.new(
              "Error del servidor al resolver autoría (HTTP #{response['status']})",
              status: response['status']
            )
          end
        end

        # #1598: a 403 can be a structured rejection (the library draft
        # refused by role) — its stable code and message must reach the user
        # instead of a license wording that sends them the wrong way. A 403
        # without a parseable envelope stays the license/capability block.
        def forbidden_error(response, expected_request, logger)
          issues = forbidden_issues(response, expected_request)
          first = issues.first
          unless first
            logger&.info('authoring_resolve_license_blocked')
            return AuthoringResolveError.new('Licencia requerida para resolver autoría', status: 403)
          end

          logger&.info('authoring_resolve_forbidden', code: first.code)
          AuthoringResolveError.new(
            "La autoría fue rechazada (#{first.code}): #{first.message}",
            status: 403, issues: issues
          )
        end

        def forbidden_issues(response, expected_request)
          AuthoringResolveContract.parse!(response['body'], expected_request: expected_request).issues.to_a
        rescue AuthoringResolveContract::ContractError
          []
        end
      end
    end
  end
end
