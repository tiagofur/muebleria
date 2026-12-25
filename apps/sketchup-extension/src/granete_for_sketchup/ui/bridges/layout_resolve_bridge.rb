# frozen_string_literal: true

# #1264 — model-context layout resolve: the server-resolved composition for
# a definition AT THE MODEL'S DESIGN CONTEXT. A design-bound model resolves
# WITH its designId so the persisted opening constrains the fronts of the
# design's furniture (nil keeps the definition-scoped semantics). Shared by
# the update/preview/component bridges and the opening geometry convergence.
# Contract: métodos de instancia incluidos en DialogController.
module Granete
  module SketchUpExtension
    module UserInterface
      module LayoutResolveBridge
        # The design context of the bound model: nil when unbound (or when
        # the model cannot carry binding attributes — previews against mock
        # hosts stay definition-scoped).
        def authoring_design_id
          model = active_model
          return nil unless model.respond_to?(:get_attribute)

          binding = Connection::ModelBinding::Store.new(model).read
          binding&.design_id.to_s.strip.empty? ? nil : binding&.design_id
        end

        # Fetches the server-resolved composition for a definition at the
        # dialog's current parameters and board choices (role → material id),
        # parsed through the authoritative #414 transform contract. Granete
        # resolves the real furniture; nil falls back to the generic authoring
        # path (offline catalogs). A body the parser rejects fails loudly.
        def resolve_layout_for(definition, parameters, material_choices = nil, design_id = :binding)
          return nil unless @catalog_provider.respond_to?(:resolved_native_layout)

          resolved_design_id = design_id == :binding ? authoring_design_id : design_id
          @catalog_provider.resolved_native_layout(definition['furniture_definition_id'],
                                                   parameters || {}, material_choices || {},
                                                   resolved_design_id)
        end

        # #1861: every edit of an EXISTING furniture resolves through this
        # target — its own metadata carries the identity (its grip, #1532)
        # and the edits made inside it.
        def furniture_authoring
          @furniture_authoring ||= Library::FurnitureAuthoring.new(catalog_provider: @catalog_provider)
        end

        def furniture_authoring_target(entity, definition, parameters, material_choices, design_id = :binding)
          metadata = @metadata_store_factory.call(active_model).read(entity)
          furniture_authoring.target(
            definition: definition, parameters: parameters, material_choices: material_choices,
            metadata: metadata, design_id: design_id == :binding ? authoring_design_id : design_id
          )
        end

        # Resolves the furniture as it stands with these parameters/materials.
        # Returns [result, edits to persist], or nil when this catalog cannot
        # resolve a composition. Relationships are not echoed: the server
        # derives them again for the new values (a stale station count would
        # win as authored).
        def resolve_furniture_composition(target, request_context)
          base = furniture_authoring.base(target)
          return nil if base.nil?

          if Library::AuthoringEdits.empty?(target.edits)
            snapshot = base.relationships && { 'relationships' => base.relationships }
            return [Host::LayoutResolveResult.new(
              layout: base.layout, message_id: request_context[:message_id],
              idempotency_key: request_context[:idempotency_key], normalized_snapshot: snapshot
            ), target.edits]
          end

          composition = Library::AuthoringEdits.compose(base, target.edits, target.definition)
          [submit_furniture_composition(target, composition, request_context, relationships: nil),
           composition.edits]
        end

        def submit_furniture_composition(target, composition, request_context, **overrides)
          result = furniture_authoring.submit(
            furniture_authoring.furniture_request(target, composition, **overrides),
            message_id: request_context[:message_id] || "msg-#{SecureRandom.hex(4)}",
            idempotency_key: request_context[:idempotency_key] || "idemp-#{SecureRandom.hex(4)}"
          )
          return result if result

          raise Library::AuthoringResolveError, 'No se pudo resolver la autoría en el servidor autoritativo'
        end
      end
    end
  end
end
