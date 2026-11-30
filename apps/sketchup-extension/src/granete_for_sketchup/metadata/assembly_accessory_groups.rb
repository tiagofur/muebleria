# frozen_string_literal: true

require 'json'

# #1583 — grupos de inserto por ensamble (cajón) de un mueble. El layout del
# servidor publica, en cada bahía, los grupos de inserto (galería /
# BOXCOVER / BOXCAP) que ofrece el kit que ESA bahía monta
# (`accessoryGroupCodes`); la materialización los guarda en la definición
# del mueble para que el Inspector ofrezca la excepción de inserto del cajón
# seleccionado sólo con grupos reales de esa bahía — nunca uno de otra altura.
# Autoridad del servidor; el plugin sólo la lee.
module Granete
  module SketchUpExtension
    module Metadata
      module AssemblyAccessoryGroups
        DICTIONARY = 'com.granete.sketchup_extension'
        KEY = 'assembly_accessory_groups.v1'

        module_function

        # groups: { assemblyInstanceId => [groupCode, …] }. Un mapa vacío
        # borra el dato anterior (ninguna bahía ofrece insertos tras el resolve).
        def write(definition, groups)
          return unless definition.respond_to?(:set_attribute)

          clean = groups.each_with_object({}) do |(id, codes), acc|
            list = Array(codes).map { |code| code.to_s.strip }.reject(&:empty?).uniq
            acc[id.to_s] = list unless id.to_s.strip.empty? || list.empty?
          end
          if clean.empty?
            if definition.respond_to?(:delete_attribute)
              definition.delete_attribute(DICTIONARY, KEY)
            else
              definition.set_attribute(DICTIONARY, KEY, '{}')
            end
          else
            definition.set_attribute(DICTIONARY, KEY, JSON.generate(clean))
          end
        end

        def read(definition)
          return {} unless definition.respond_to?(:get_attribute)

          raw = definition.get_attribute(DICTIONARY, KEY)
          return {} unless raw.is_a?(String) && !raw.empty?

          parsed = JSON.parse(raw)
          return {} unless parsed.is_a?(Hash)

          parsed.each_with_object({}) do |(id, codes), acc|
            list = Array(codes).select { |code| code.is_a?(String) && !code.strip.empty? }
            acc[id] = list unless list.empty?
          end
        rescue JSON::ParserError
          {}
        end
      end
    end
  end
end
