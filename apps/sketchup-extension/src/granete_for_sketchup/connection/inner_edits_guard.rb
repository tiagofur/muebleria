# frozen_string_literal: true

module Granete
  module SketchUpExtension
    module Connection
      # #1864 — temporary publication guard. The server does not store what the
      # designer edited INSIDE a furniture (Library::AuthoringEdits) yet: a
      # revision would freeze, cut and drill the plain definition. Until #1863
      # lands, such furniture never publishes silently.
      module InnerEditsGuard
        CODE = 'inner_edits_unpublished'

        module_function

        # Ids of the furniture in the publication scope with inner edits, in
        # manifest order.
        def edited_ids(model, metadata_store, furniture_instance_ids)
          furniture_instance_ids.reject do |id|
            entity = ProjectFurniture::ManagedFurniture.locate(model, metadata_store, id)['entity']
            edits = entity && metadata_store.read(entity)&.fetch(Library::AuthoringEdits::METADATA_KEY, nil)
            Library::AuthoringEdits.empty?(edits && Library::AuthoringEdits.normalize(edits))
          end
        end

        # Typed publish failure naming them, or nil when nothing blocks.
        def failure(model, metadata_store, manifest, host)
          ids = edited_ids(model, metadata_store, manifest['items'].map { |item| item['furnitureInstanceId'] })
          return nil if ids.empty?

          names = Array(host.is_a?(Hash) ? host['items'] : nil).to_h { |item| [item['id'], item['displayName']] }
          { 'ok' => false, 'code' => CODE,
            'reason' => 'Granete todavía no lleva al despiece las piezas o los herrajes editados dentro de un mueble',
            'furniture' => ids.map { |id| { 'furnitureInstanceId' => id, 'displayName' => names[id] } } }
        end
      end
    end
  end
end
