# frozen_string_literal: true

module Granete
  module SketchUpExtension
    class Lifecycle
      def initialize(open_dialog:, close_dialog:, logger:, migrate_models: nil, toggle_library_dev_mode: nil,
                     draw_room_walls: nil, add_room_opening: nil)
        @open_dialog = open_dialog
        @close_dialog = close_dialog
        # #416: optional entry point for the legacy-model migration review.
        @migrate_models = migrate_models
        # #1102 restante 2: optional bibliotecario dev-mode toggle.
        @toggle_library_dev_mode = toggle_library_dev_mode
        # #1669 PS-6: optional «dibujar muros» entry point.
        @draw_room_walls = draw_room_walls
        # #1674 PS-11: optional «agregar ventana/puerta/pasaje» entry point (kind).
        @add_room_opening = add_room_opening
        @logger = logger
        @menu_registered = false
        @started = false
      end

      def start
        register_menu unless @menu_registered
        return self if @started

        @started = true
        @logger.info('extension_started')
        self
      end

      def shutdown
        return self unless @started

        @close_dialog.call
        @started = false
        @logger.info('extension_stopped')
        self
      end

      def started?
        @started
      end

      private

      def register_menu
        ::UI.menu('Extensions').add_item('Abrir Granete') { @open_dialog.call }
        register_room_walls_menu
        register_migration_menu
        register_library_dev_mode_menu
        register_toolbar
        @menu_registered = true
      end

      # #1669 PS-6: the room-walls tool; the walls ride the next publication.
      def register_room_walls_menu
        return unless @draw_room_walls

        ::UI.menu('Extensions').add_item('Granete: dibujar muros') { @draw_room_walls.call }
        register_room_openings_menu
      end

      # #1674 PS-11: one entry per opening kind; the opening rides its wall.
      def register_room_openings_menu
        return unless @add_room_opening

        { 'window' => 'ventana', 'door' => 'puerta', 'pass' => 'pasaje' }.each do |kind, label|
          ::UI.menu('Extensions').add_item("Granete: agregar #{label}") { @add_room_opening.call(kind) }
        end
      end

      # Legacy Group → native migration review (#416). The entry is always
      # present; the review itself reports whatever the scan finds.
      def register_migration_menu
        return unless @migrate_models

        ::UI.menu('Extensions').add_item('Migrar modelos anteriores…') { @migrate_models.call }
      end

      # #1102 restante 2: bibliotecario dev tool — with dev mode ON the
      # plugin resolves the AUTHORING state (draft edits included) and the
      # release pin never moves. Present only when the application wires it.
      def register_library_dev_mode_menu
        return unless @toggle_library_dev_mode

        ::UI.menu('Extensions').add_item('Granete: alternar modo dev de biblioteca (borrador)') do
          ::UI.messagebox(library_dev_mode_message(@toggle_library_dev_mode.call))
        end
      end

      # #1598: the toggle answers 'DENIED' when the session lacks the
      # server-confirmed capability; nothing changed and the user is told why.
      def library_dev_mode_message(state)
        if state == 'DENIED'
          return 'El modo dev de biblioteca es sólo para administración e ingeniería. No se cambió nada.'
        end

        "Modo dev de biblioteca: #{state}. " \
          'Los resolves usan el ESTADO DE AUTORÍA (borrador) mientras esté en ON.'
      end

      # A toolbar button keeps the panel one click away: the Extensions menu
      # auto-nests items under a Granete submenu in SketchUp 2026, which users
      # routinely miss.
      def register_toolbar
        command = ::UI::Command.new('Abrir Granete') { @open_dialog.call }
        command.tooltip = 'Granete: biblioteca de muebles del taller'
        command.status_bar_text = 'Abre la biblioteca de muebles del taller'
        directory = __dir__.dup
        directory.force_encoding('UTF-8')
        icons = File.expand_path('resources/icons', directory)
        command.small_icon = File.join(icons, 'granete_16.png')
        command.large_icon = File.join(icons, 'granete_24.png')
        toolbar = ::UI::Toolbar.new('Granete')
        toolbar.add_item(command)
        toolbar.restore
      end
    end

    # SketchUp does not stop already-loaded Ruby when an item is unchecked in
    # the Extension Manager. AppObserver#onUnloadExtension is the host
    # notification surface for user deactivation, so session cleanup hangs off
    # it instead of pretending uncheck is an unload. The host API declares
    # AppObserver as a class: observers subclass it, including it raises
    # TypeError at load time.
    class AppLifecycleObserver < ::Sketchup::AppObserver
      attr_reader :extension_name, :extension_id

      def initialize(extension_name:, extension_id:, on_unload:, on_model_change: nil,
                     on_document_opened: nil)
        super()
        @extension_name = extension_name
        @extension_id = extension_id
        @on_unload = on_unload
        @on_model_change = on_model_change
        @on_document_opened = on_document_opened
      end

      def onUnloadExtension(extension_id)
        identifier = extension_id.to_s
        return unless [@extension_name, @extension_id].include?(identifier)

        @on_unload.call
      end

      def onNewModel(model)
        @on_document_opened&.call(model)
        @on_model_change&.call(model)
      end

      def onOpenModel(model)
        @on_document_opened&.call(model)
        @on_model_change&.call(model)
      end

      def onActivateModel(model)
        @on_model_change&.call(model)
      end
    end
  end
end
