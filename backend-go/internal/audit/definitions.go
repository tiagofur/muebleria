package audit

var roleNames = map[string]string{
	"admin": "Admin", "user": "Sin puesto", "vendedor": "Vendedor",
	"gerente_ventas": "Gerente de ventas", "gerente_produccion": "Gerente de producción",
	"ingeniero": "Ingeniero", "produccion": "Producción", "almacen": "Almacén",
}

var sectorNames = map[string]string{
	"warehouse": "Almacén", "cutting": "Corte", "cnc": "CNC", "edge_banding": "Encintado",
	"assembly": "Armado", "packaging": "Embalaje", "shipping": "Despacho", "installation": "Instalación",
	"herrajes": "Herrajes", "tableros": "Tableros", "cintillas": "Cintillas",
}

var membershipStatusNames = map[string]string{
	"active": "Activa", "suspended": "Suspendida", "left": "Dada de baja",
}

var organizationStatusNames = map[string]string{
	"provisioning": "En preparación", "provisioning_failed": "Preparación fallida", "active": "Activo", "suspended": "Suspendido",
	"offboarding": "En cierre", "terminated": "Cerrado",
}

var clientTypeNames = map[string]string{
	"web": "Navegador web", "mobile": "Aplicación móvil", "sketchup": "SketchUp", "support": "Soporte",
}

var mfaMethodNames = map[string]string{"totp": "Aplicación de códigos", "recovery": "Código de respaldo"}

var exportFormatNames = map[string]string{"csv": "CSV", "json": "JSON"}

var stepUpScopeNames = map[string]string{
	"organization_admin": "Administración del taller", "platform_admin": "Administración de la plataforma",
	"support_access": "Acceso de soporte", "device_enrollment": "Conexión de un dispositivo",
	"security_admin": "Administración de seguridad",
}

var commercialStatusNames = map[string]string{
	"draft": "Borrador", "sent": "Enviado", "won": "Ganado", "lost": "Perdido",
	"expired": "Vencido", "cancelled": "Cancelado",
}

var channelNames = map[string]string{"email": "Correo", "whatsapp": "WhatsApp"}

var paymentKindNames = map[string]string{"deposit": "Anticipo", "payment": "Pago"}

var gripZoneNames = map[string]string{"lower": "Muebles bajos", "upper": "Muebles altos"}

var quoteStatusNames = map[string]string{
	"draft": "Borrador", "published": "Publicada", "accepted": "Aceptada", "superseded": "Reemplazada",
}

var priceKindNames = map[string]string{"material": "Tableros", "edge": "Cintillas", "hardware": "Herrajes"}

var reasonNames = map[string]string{
	"logout": "Cierre de sesión", "no_membership": "La cuenta no pertenece a un taller activo",
	"refresh_reuse_detected":    "Se reutilizó una credencial ya usada",
	"refresh_authority_invalid": "La cuenta o la membresía ya no permite continuar",
	"device_revoked":            "Dispositivo desconectado", "self_revocation": "Cerrada por la propia persona",
}

var relationshipStatusNames = map[string]string{
	"draft": "Borrador", "invited": "Esperando respuesta", "active": "Activo", "suspended": "Suspendido", "terminated": "Terminado",
}

var relationshipTypeNames = map[string]string{
	"sales_channel": "Canal de venta", "manufacturer": "Fabricante", "installation_partner": "Instalador", "service_partner": "Servicio",
}

var relationshipCapabilityNames = map[string]string{
	"catalog:consume": "Usar el catálogo", "catalog:receive_updates": "Recibir actualizaciones del catálogo",
	"quote:submit": "Enviar cotizaciones", "quote:view": "Ver cotizaciones enviadas",
	"manufacturing_order:create": "Pedir fabricación", "manufacturing_order:view_status": "Ver el avance de la fabricación",
	"manufacturing_order:review": "Revisar pedidos de fabricación", "installation_order:assign": "Encargar instalaciones",
	"installation_order:execute": "Realizar instalaciones", "commercial_status:share": "Compartir el estado comercial",
}

func reason() Field { return text("reason", "Motivo") }

// codedReason is a server-authored code: an unknown one is not shown raw.
func codedReason() Field { return enum("reason", "Motivo", reasonNames) }

var organizationTransition = fields(
	enum("from_status", "Estado anterior", organizationStatusNames),
	enum("to_status", "Estado nuevo", organizationStatusNames),
	reason(),
	number("support_sessions_ended", "Sesiones de soporte cerradas"),
	hidden("from_version", "to_version", "credential_version", "impact_version"),
)

// The two workshops of a relationship read the same event, so the sentence does
// not say "the workshop".
var relationshipFields = fields(
	text("acting_organization", "Taller que lo hizo"),
	text("source_organization", "Taller que propuso"), text("target_organization", "Taller invitado"),
	enum("relationship_type", "Tipo", relationshipTypeNames),
	enum("from_status", "Estado anterior", relationshipStatusNames), enum("to_status", "Estado nuevo", relationshipStatusNames),
	reason(), enumList("capabilities", "Permisos", relationshipCapabilityNames),
	enumList("previous_capabilities", "Permisos anteriores", relationshipCapabilityNames),
	enumList("proposed_capabilities", "Permisos propuestos", relationshipCapabilityNames),
	dateTime("valid_to", "Vigente hasta"), dateTime("previous_valid_to", "Vigencia anterior"), dateTime("proposed_valid_to", "Vigencia propuesta"),
	number("open_work_count", "Obras abiertas"),
	hidden(RelationshipKey, "acting_organization_id", "source_organization_id", "target_organization_id", "terms_version", "to_version", "origin"),
)

var catalogSubscriptionFields = fields(relationshipFields,
	number("catalog_version", "Versión del catálogo"), number("previous_catalog_version", "Versión anterior"),
	hidden("subscription_id", "publication_id"),
)

var releaseIdentity = fields(
	number("release_number", "Liberación"),
	hidden("production_release_id", "project_id", "design_revision_id", "manufacturing_fingerprint"),
)

var releaseWorkDecision = fields(releaseIdentity, reason(), hidden("expected_version"), hiddenObject("commitments", "kind", "count", "release_linked"))

var gripStyleFields = fields(
	text("name", "Jaladera"), enum("zone", "Zona", gripZoneNames),
	boolean("offered", "Se ofrece en ventas"), boolean("is_default", "Es la predeterminada"),
	hidden("grip_style_id", "version", "previous_version"),
	hiddenObject("by_furniture_type", "*.mode", "*.handleHardwareId", "*.topProfileId", "*.betweenProfileId", "*.bottomProfileId", "*.overhangMm"),
)

var catalogPublicationFields = fields(
	number("version", "Versión"), number("product_count", "Muebles"), boolean("breaking", "Cambia algo que ya se podía elegir"), reason(),
	hidden("publication_id", "revision", "content_fingerprint"),
)

// What the store pays is not here: not everybody who reads the trail sees it.
var manufacturingOrderFields = fields(relationshipFields,
	text("project_name", "Obra"), number("quote_revision_number", "Cotización"), number("submission_number", "Envío"), text("committed_date", "Fecha comprometida"),
	hidden("manufacturing_order_id", "project_id", "quote_revision_id", "order_version", "order_status"),
)

// The other workshops of the project read it too: no customer, place nor price.
var installationOrderFields = fields(
	text("project_name", "Obra"), text("acting_organization", "Taller que lo hizo"), text("installer_organization", "Taller que instala"), reason(),
	text("scheduled_from", "Desde"), text("scheduled_to", "Hasta"),
	hidden("installation_order_id", "project_id", "acting_organization_id", "installer_organization_id", "order_version", "order_status"),
)

var partnerPriceFields = fields(relationshipFields,
	number("price_version", "Versión de los precios"), dateTime("effective_from", "Rige desde"), number("product_count", "Muebles con precio"),
	hidden("price_policy_id"),
)

var factoryPriceBookFields = fields(
	text("name", "Lista"), number("version", "Versión"), reason(), hidden("price_book_id", "publication_id", "revision"),
)

var storeCatalogProductFields = fields(
	text("name", "Mueble"), boolean("hidden", "Oculto"), boolean("unavailable", "No disponible"),
	number("retail_price", "Precio de referencia"), text("retail_currency", "Moneda"), number("previous_retail_price", "Precio anterior"),
	hidden("product_id", "subscription_id", "version"),
)

var quoteDiscountFields = fields(
	number("revision_number", "Revisión"), number("discount_percent", "Descuento (%)"), number("limit_percent", "Su límite (%)"),
	number("previous_sale_total", "Total anterior"), number("new_sale_total", "Total con descuento"), text("currency", "Moneda"), reason(),
	hidden("project_id", "quote_revision_id", "source_quote_revision_id", "discount_request_id"),
)

var storeRetailFields = fields(
	text("factory_name", "Fábrica"), number("price_version", "Versión de los precios"), dateTime("effective_from", "Rige desde"),
	number("markup_percent", "Aumento (%)"), number("seller_discount_percent", "Descuento de vendedores (%)"),
	number("manager_discount_percent", "Descuento de gerencia (%)"), number("promotion_count", "Promociones"),
	hidden("retail_policy_id", "relationship_id"),
)

var paymentFields = fields(
	number("amount", "Importe"), text("currency", "Moneda"), enum("kind", "Tipo", paymentKindNames),
	hidden("project_id", "payment_id", "project_event_id", "project_event"),
)

var noticeIdentity = hidden("notice_id", "project_id", "milestone", "milestone_key", "attempt", "confirmed")

var pairingIdentity = hidden("grant_id", "project_id", "design_id", "action", "pinned_base_revision_id",
	"initiating_session_id", "exchanging_device_session", "persisted_base_rev_id")

var quoteRevisionFields = fields(
	number("revision_number", "Revisión"), enum("status", "Estado", quoteStatusNames),
	number("item_count", "Muebles"),
	hidden("project_id", "quote_revision_id", "source", "created_furniture_instance", "base_quote_revision_id",
		"design_id", "working_version", "working_fingerprint", "created_quote_line_ids"),
)

var sessionRevoked = fields(
	enum("client_type", "Aplicación", clientTypeNames), codedReason(),
	hidden("session_id", "target_membership_id", "family_id"),
)

var definitions = []Definition{
	// --- Ingresos y sesiones ---
	{Type: "login_success", Category: CategoryAccess, Sentence: "{actor} inició sesión.",
		Fields: fields(enum("transport", "Desde", clientTypeNames), hidden("session_id", "selection_required"))},
	{Type: "login_failed", Category: CategoryAccess, Attention: true, Sentence: "Un intento de ingreso de {actor} fue rechazado.",
		Fields: fields(enum("transport", "Desde", clientTypeNames), codedReason())},
	{Type: "logout", Category: CategoryAccess, Sentence: "{actor} cerró sesión.",
		Fields: hidden("session_id", "family_id", "reason")},
	{Type: "organization_selected", Category: CategoryAccess, Sentence: "{actor} entró al taller.",
		Fields: hidden("session_id")},
	{Type: "refresh_rotated", Category: CategoryAccess, Routine: true, Sentence: "Se renovó la sesión de {actor}.",
		Fields: hidden("session_id", "family_id", "generation")},
	{Type: "refresh_reuse_detected", Category: CategoryAccess, Attention: true,
		Sentence: "Se cerró una sesión de {actor} porque alguien reutilizó una credencial ya usada.",
		Fields:   hidden("session_id", "family_id", "reason")},
	{Type: "session_revoked", Category: CategoryAccess, Sentence: "Se cerró una sesión de {actor}.", Fields: sessionRevoked},
	{Type: "session_revoked_self", Category: CategoryAccess, Sentence: "{actor} cerró una de sus sesiones.", Fields: sessionRevoked},
	{Type: "session_revoked_by_organization_admin", Category: CategoryAccess, Sentence: "{actor} cerró una sesión de {target}.",
		Fields: fields(enum("client_type", "Aplicación", clientTypeNames), reason(), hidden("session_id", "target_membership_id"))},
	{Type: "session_revoked_by_platform", Category: CategoryAccess, Sentence: "{actor} cerró una sesión de {target}.",
		Fields: fields(enum("client_type", "Aplicación", clientTypeNames), reason(), hidden("session_id", "target_membership_id"))},
	{Type: "password_reset_issued", Category: CategoryAccess, Sentence: "{actor} creó un enlace para restablecer la contraseña de {target}.",
		Fields: fields(dateTime("expires_at", "El enlace vence"), hidden("issued_via"))},
	{Type: "password_reset_completed", Category: CategoryAccess, Sentence: "{actor} restableció su contraseña.",
		Fields: fields(number("revoked_sessions", "Sesiones cerradas"))},
	{Type: "mfa_enrollment_started", Category: CategoryAccess, Sentence: "{actor} empezó a activar la verificación en dos pasos.",
		Fields: hidden("factor_id")},
	{Type: "mfa_factor_enabled", Category: CategoryAccess, Sentence: "{actor} activó la verificación en dos pasos.",
		Fields: hidden("factor_id", "factor_type", "recovery_count", "count")},
	{Type: "mfa_recovery_codes_generated", Category: CategoryAccess, Sentence: "{actor} generó nuevos códigos de respaldo.",
		Fields: fields(number("count", "Códigos generados"), hidden("factor_id"))},
	{Type: "mfa_factor_removed", Category: CategoryAccess, Attention: true, Sentence: "{actor} quitó un método de verificación en dos pasos.",
		Fields: fields(boolean("was_last_factor", "Era el último método"), hidden("factor_id", "recovery_revoked"))},
	{Type: "mfa_recovery_code_used", Category: CategoryAccess, Attention: true, Sentence: "{actor} usó un código de respaldo.",
		Fields: fields(enum("scope", "Para", stepUpScopeNames), hidden("recovery_code_id", "session_id"))},
	{Type: "mfa_verification_failed", Category: CategoryAccess, Attention: true, Sentence: "Falló la verificación en dos pasos de {actor}.",
		Fields: hidden("purpose", "reason", "factor_id")},
	{Type: "step_up_succeeded", Category: CategoryAccess, Sentence: "{actor} confirmó su identidad para una acción delicada.",
		Fields: fields(enum("scope", "Para", stepUpScopeNames), enum("method", "Método", mfaMethodNames), hidden("session_id", "expires_at"))},
	{Type: "step_up_failed", Category: CategoryAccess, Attention: true, Sentence: "{actor} no pudo confirmar su identidad para una acción delicada.",
		Fields: fields(enum("scope", "Para", stepUpScopeNames), enum("method", "Método", mfaMethodNames), hidden("session_id", "reason"))},
	{Type: "account_disabled", Category: CategoryAccess, Sentence: "{actor} deshabilitó la cuenta de {target}.", Fields: fields(reason())},
	{Type: "account_reactivated", Category: CategoryAccess, Sentence: "{actor} reactivó la cuenta de {target}.", Fields: fields(reason())},
	{Type: "platform_admin_granted", Category: CategoryAccess, Attention: true, Sentence: "{target} recibió acceso de administración de la plataforma.",
		Fields: hidden("source")},
	{Type: "security_audit_purged", Category: CategoryAccess, Sentence: "Se borraron del historial los eventos con más de dos años.",
		Fields: fields(number("deleted_count", "Eventos borrados"), dateTime("before", "Anteriores a"))},
	{Type: "security_audit_exported", Category: CategoryAccess, Sentence: "{actor} exportó el historial de seguridad.",
		Fields: fields(number("row_count", "Eventos exportados"), dateTime("from", "Desde"), dateTime("to", "Hasta"), enum("format", "Formato", exportFormatNames),
			hidden("category", "actor_user_id", "filter_resource_type", "filter_resource_id", "filter_relationship_id", "filter_support_session_id"))},

	// --- Equipo ---
	{Type: "invitation_created", Category: CategoryTeam, Sentence: "{actor} invitó a {email} al taller.", Fields: hidden("invitation_id")},
	{Type: "invitation_resent", Category: CategoryTeam, Sentence: "{actor} volvió a enviar la invitación de {email}.", Fields: hidden("invitation_id")},
	{Type: "invitation_revoked", Category: CategoryTeam, Sentence: "{actor} canceló la invitación de {email}.", Fields: fields(reason(), hidden("invitation_id"))},
	{Type: "invitation_expired", Category: CategoryTeam, Sentence: "Venció la invitación de {email}.", Fields: hidden("invitation_id")},
	{Type: "invitation_accepted", Category: CategoryTeam, Sentence: "{actor} aceptó la invitación al taller.", Fields: hidden("invitation_id", "membership_id")},
	{Type: "invitation_acceptance_failed", Category: CategoryTeam, Attention: true, Sentence: "Se rechazó un intento de aceptar la invitación de {email}.",
		Fields: hidden("invitation_id", "reason")},
	{Type: "membership_created", Category: CategoryTeam, Sentence: "{target} se incorporó al taller.", Fields: hidden("invitation_id", "membership_id")},
	{Type: "membership_granted", Category: CategoryTeam, Sentence: "{target} recibió acceso al taller.",
		Fields: fields(enumList("roles", "Roles", roleNames), hidden("source"))},
	{Type: "membership_roles_changed", Category: CategoryTeam, Sentence: "{actor} cambió los roles de {target}.",
		Fields: fields(state("before", "Antes"), state("after", "Ahora"), hidden("target_membership_id", "target_user_id"))},
	{Type: "membership_suspended", Category: CategoryTeam, Sentence: "{actor} suspendió a {target}.",
		Fields: fields(reason(), state("before", "Antes"), state("after", "Ahora"), hidden("target_membership_id", "target_user_id"))},
	{Type: "membership_reactivated", Category: CategoryTeam, Sentence: "Se reactivó el acceso de {target}.",
		Fields: fields(reason(), state("before", "Antes"), state("after", "Ahora"), hidden("target_membership_id", "target_user_id", "invitation_id", "membership_id"))},
	{Type: "membership_sessions_revoked", Category: CategoryTeam, Sentence: "{actor} cerró todas las sesiones de {target}.",
		Fields: fields(reason(), hiddenObject("before", "version"), hiddenObject("after", "version"), hidden("target_membership_id", "target_user_id"))},
	{Type: "membership_sectors_changed", Category: CategoryTeam, Sentence: "{actor} cambió los sectores de {target}.",
		Fields: fields(enumList("sectors_before", "Antes", sectorNames), enumList("sectors_after", "Ahora", sectorNames), reason(), hidden("membership_id"))},
	{Type: "membership_offboarding_previewed", Category: CategoryTeam, Sentence: "{actor} revisó qué implica dar de baja a una persona.",
		Fields: fields(number("transfer_required_count", "Responsabilidades por reasignar"), number("blocking_count", "Trabajos que impiden la baja"), hidden("membership_id", "impact_version"))},
	{Type: "membership_offboarded", Category: CategoryTeam, Sentence: "{actor} dio de baja a {target}.",
		Fields: fields(reason(), state("membership_before", "Antes"), state("membership_after", "Ahora"),
			hidden("membership_id", "impact_version", "customer_owner_membership_id", "sales_project_owner_membership_id",
				"engineer_membership_id", "warranty_technician_membership_id"),
			hiddenObject("inventory", "OrganizationID", "MembershipID", "UserID", "CustomerOwnershipCount", "SalesProjectOwnershipCount",
				"EngineerAssignmentCount", "OpenWarrantyAssignmentCount", "ActiveProductionClaimCount"))},
	{Type: "organization_admin_transferred", Category: CategoryTeam, Sentence: "{actor} transfirió la administración del taller a {target}.",
		Fields: fields(reason(), enumList("target_roles_before", "Roles anteriores de quien recibe", roleNames),
			enumList("target_roles_after", "Roles nuevos de quien recibe", roleNames),
			enumList("source_roles_before", "Roles anteriores de quien transfiere", roleNames),
			enumList("source_roles_after", "Roles nuevos de quien transfiere", roleNames),
			hidden("source_membership_id", "target_membership_id", "demote_source"))},
	{Type: "last_admin_blocked", Category: CategoryTeam, Attention: true,
		Sentence: "Se impidió una acción de {actor} porque dejaba al taller sin administrador.", Fields: hidden("command_path")},
	{Type: "seat_limit_blocked", Category: CategoryTeam, Attention: true,
		Sentence: "Se impidió sumar a una persona porque el taller alcanzó su límite de miembros.",
		Fields:   hidden("command_path", "command", "invitation_id")},

	// --- Taller ---
	{Type: "organization_created", Category: CategoryOrganization, Sentence: "Se creó el taller.", Fields: hidden("reason", "source")},
	{Type: "organization_provisioning_started", Category: CategoryOrganization, Sentence: "{actor} empezó a preparar el taller.",
		Fields: hidden("bootstrap_admin_user_id", "catalog_strategy")},
	{Type: "organization_provisioning_completed", Category: CategoryOrganization, Sentence: "El taller quedó listo para usarse.",
		Fields: hidden("status", "version")},
	{Type: "organization_provisioning_failed", Category: CategoryOrganization, Attention: true, Sentence: "No se pudo crear un taller.",
		Fields: hidden("target_hash", "error_code")},
	{Type: "organization_readiness_failed", Category: CategoryOrganization, Attention: true, Sentence: "No se pudo activar un taller porque no estaba completo.",
		Fields: hidden("target_hash", "error_code")},
	{Type: "organization_renamed", Category: CategoryOrganization, Sentence: "{actor} cambió el nombre del taller.",
		Fields: fields(text("previous_name", "Antes"), text("name", "Ahora"))},
	{Type: "organization_license_updated", Category: CategoryOrganization, Sentence: "{actor} cambió la licencia del taller.",
		Fields: fields(text("license_plan", "Plan"), dateTime("license_expires_at", "Vence"))},
	{Type: "organization_library_type_changed", Category: CategoryOrganization, Sentence: "{actor} cambió el tipo de biblioteca del taller.",
		Fields: hidden("previous_library_type", "library_type")},
	{Type: "organization_entitlements_changed", Category: CategoryOrganization, Sentence: "{actor} cambió los límites y funciones del taller.",
		Fields: fields(reason(), hidden("from_version", "to_version"))},
	{Type: "organization_suspended", Category: CategoryOrganization, Attention: true, Sentence: "{actor} suspendió el taller.", Fields: organizationTransition},
	{Type: "organization_reactivated", Category: CategoryOrganization, Sentence: "{actor} reactivó el taller.", Fields: organizationTransition},
	{Type: "organization_offboarding_started", Category: CategoryOrganization, Attention: true, Sentence: "{actor} inició el cierre del taller.", Fields: organizationTransition},
	{Type: "organization_terminated", Category: CategoryOrganization, Attention: true, Sentence: "{actor} cerró el taller.", Fields: organizationTransition},

	// --- Red de talleres ---
	{Type: "relationship_proposed", Category: CategoryOrganization, Attention: true, Sentence: "{actor} propuso un vínculo entre dos talleres.", Fields: relationshipFields},
	{Type: "relationship_accepted", Category: CategoryOrganization, Attention: true, Sentence: "{actor} aceptó el vínculo entre los talleres.", Fields: relationshipFields},
	{Type: "relationship_activated", Category: CategoryOrganization, Sentence: "Quedó activo el vínculo entre la fábrica y su tienda.", Fields: relationshipFields},
	{Type: "relationship_terms_proposed", Category: CategoryOrganization, Attention: true, Sentence: "{actor} propuso cambiar las condiciones del vínculo entre los talleres.", Fields: relationshipFields},
	{Type: "relationship_policy_updated", Category: CategoryOrganization, Attention: true, Sentence: "{actor} cambió las condiciones del vínculo entre los talleres.", Fields: relationshipFields},
	{Type: "relationship_terms_declined", Category: CategoryOrganization, Sentence: "{actor} descartó el cambio de condiciones del vínculo.", Fields: relationshipFields},
	{Type: "relationship_suspended", Category: CategoryOrganization, Attention: true, Sentence: "{actor} suspendió el vínculo entre los talleres.", Fields: relationshipFields},
	{Type: "relationship_reactivated", Category: CategoryOrganization, Sentence: "{actor} reactivó el vínculo entre los talleres.", Fields: relationshipFields},
	{Type: "relationship_catalog_subscribed", Category: CategoryOrganization, Sentence: "{actor} suscribió la tienda al catálogo de la fábrica.", Fields: catalogSubscriptionFields},
	{Type: "relationship_catalog_updated", Category: CategoryOrganization, Sentence: "{actor} pasó la tienda a una versión nueva del catálogo de la fábrica.", Fields: catalogSubscriptionFields},
	{Type: "relationship_catalog_ended", Category: CategoryOrganization, Attention: true, Sentence: "{actor} terminó la suscripción de la tienda al catálogo de la fábrica.", Fields: catalogSubscriptionFields},
	{Type: "relationship_prices_assigned", Category: CategoryOrganization, Attention: true, Sentence: "{actor} cambió los precios de compra de la tienda.", Fields: partnerPriceFields},
	{Type: "relationship_prices_withdrawn", Category: CategoryOrganization, Attention: true, Sentence: "{actor} dejó a la tienda sin precios de compra.", Fields: partnerPriceFields},
	{Type: "relationship_store_costs_removed", Category: CategoryOrganization, Attention: true, Sentence: "{actor} quitó a la tienda los costos de la fábrica.",
		Fields: fields(relationshipFields, number("removed_count", "Costos quitados"), number("unpriced_count", "Muebles sin precio de compra"))},
	{Type: "relationship_store_recipes_withheld", Category: CategoryOrganization, Attention: true, Sentence: "{actor} ocultó a la tienda las recetas de la fábrica.", Fields: relationshipFields},
	{Type: "relationship_order_submitted", Category: CategoryOrganization, Sentence: "{actor} envió un pedido a la fábrica.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_review_started", Category: CategoryOrganization, Sentence: "{actor} empezó a revisar un pedido de la tienda.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_clarification_requested", Category: CategoryOrganization, Sentence: "{actor} pidió una aclaración sobre un pedido.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_resubmitted", Category: CategoryOrganization, Sentence: "{actor} respondió la aclaración y reenvió el pedido.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_accepted", Category: CategoryOrganization, Attention: true, Sentence: "{actor} aceptó un pedido de la tienda.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_rejected", Category: CategoryOrganization, Attention: true, Sentence: "{actor} rechazó un pedido de la tienda.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_cancelled", Category: CategoryOrganization, Attention: true, Sentence: "{actor} canceló un pedido de fabricación.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_scheduled", Category: CategoryOrganization, Sentence: "{actor} programó un pedido de la tienda.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_rescheduled", Category: CategoryOrganization, Sentence: "{actor} cambió la fecha comprometida de un pedido.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_production_started", Category: CategoryOrganization, Sentence: "{actor} empezó a fabricar un pedido de la tienda.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_ready", Category: CategoryOrganization, Sentence: "{actor} dejó un pedido listo para entregar.", Fields: manufacturingOrderFields},
	{Type: "relationship_order_completed", Category: CategoryOrganization, Sentence: "{actor} completó un pedido de la tienda.", Fields: manufacturingOrderFields},
	{Type: "installation_order_created", Category: CategoryOrganization, Sentence: "{actor} definió quién instala una obra.", Fields: installationOrderFields},
	{Type: "installation_order_assigned", Category: CategoryOrganization, Attention: true, Sentence: "{actor} asignó la instalación de una obra.", Fields: installationOrderFields},
	{Type: "installation_order_accepted", Category: CategoryOrganization, Sentence: "{actor} aceptó instalar una obra.", Fields: installationOrderFields},
	{Type: "installation_order_declined", Category: CategoryOrganization, Attention: true, Sentence: "{actor} devolvió la instalación de una obra.", Fields: installationOrderFields},
	{Type: "installation_order_planned", Category: CategoryOrganization, Sentence: "{actor} cambió el alcance o las fechas de una instalación.", Fields: installationOrderFields},
	{Type: "installation_order_cancelled", Category: CategoryOrganization, Attention: true, Sentence: "{actor} canceló la asignación de una instalación.", Fields: installationOrderFields},
	{Type: "installation_order_withdrawn", Category: CategoryOrganization, Attention: true, Sentence: "{actor} le pasó a otro taller la instalación de una obra.", Fields: installationOrderFields},
	{Type: "relationship_terminated", Category: CategoryOrganization, Attention: true, Sentence: "{actor} terminó el vínculo entre los talleres.", Fields: relationshipFields},

	// --- Soporte ---
	{Type: "support_session_started", Category: CategorySupport, Attention: true, Sentence: "{actor} abrió una sesión de soporte en el taller.",
		Fields: fields(reason(), dateTime("expires_at", "Vence"), hidden("session_id", "organization_credential_version"))},
	{Type: "support_session_ended", Category: CategorySupport, Sentence: "{actor} cerró la sesión de soporte.", Fields: hidden("session_id", "via")},

	// --- Dispositivos y SketchUp ---
	{Type: "device_enrollment_created", Category: CategoryDevices, Sentence: "Un dispositivo pidió conectarse.",
		Fields: fields(enum("client_type", "Aplicación", clientTypeNames), text("display_name", "Dispositivo"), hidden("enrollment_id"))},
	{Type: "device_enrollment_approved", Category: CategoryDevices, Sentence: "{actor} autorizó un dispositivo.",
		Fields: fields(enum("client_type", "Aplicación", clientTypeNames), hidden("enrollment_id"))},
	{Type: "device_exchanged", Category: CategoryDevices, Sentence: "Un dispositivo de {actor} quedó conectado.",
		Fields: hidden("device_id", "session_id", "enrollment_id")},
	{Type: "device_revoked", Category: CategoryDevices, Sentence: "{actor} desconectó uno de sus dispositivos.",
		Fields: hidden("device_id", "client_type", "session_id", "reason")},
	{Type: "device_revoked_by_organization_admin", Category: CategoryDevices, Sentence: "{actor} desconectó un dispositivo de {target}.",
		Fields: fields(enum("client_type", "Aplicación", clientTypeNames), reason(), hidden("device_id", "session_id"))},
	{Type: "device_revoked_with_session", Category: CategoryDevices, Sentence: "Se desconectó un dispositivo de {target} al cerrar su sesión.",
		Fields: hidden("device_id", "client_type", "session_id", "reason")},
	{Type: "device_revoked_membership_left", Category: CategoryDevices, Sentence: "Se desconectó un dispositivo de {target} porque perdió el acceso al taller.",
		Fields: hidden("device_id", "client_type", "session_id", "reason")},
	{Type: "design_pairing_grant_created", Category: CategoryDevices, Sentence: "{actor} generó un código para abrir un diseño en SketchUp.", Fields: pairingIdentity},
	{Type: "design_pairing_grant_exchanged", Category: CategoryDevices, Sentence: "{actor} usó un código para abrir un diseño en SketchUp.", Fields: pairingIdentity},
	{Type: "design_pairing_grant_confirmed", Category: CategoryDevices, Sentence: "{actor} abrió un diseño en SketchUp.", Fields: pairingIdentity},
	{Type: "design_pairing_grant_cancelled", Category: CategoryDevices, Sentence: "{actor} canceló un código para abrir un diseño en SketchUp.", Fields: pairingIdentity},

	// --- Catálogo y precios ---
	{Type: "catalog_prices_updated", Category: CategoryCatalog, Sentence: "{actor} actualizó precios del catálogo.",
		Fields: fields(enum("kind", "Tipo", priceKindNames), number("items", "Precios cambiados"), number("percent", "Porcentaje"), hidden("batch_id", "source"))},
	{Type: "catalog_hardware_deleted", Category: CategoryCatalog, Sentence: "{actor} eliminó un herraje del catálogo.",
		Fields: fields(text("code", "Código"), hidden("hardware_id", "deleted_ids", "removed_from_groups"))},
	{Type: "hardware_asset_finalized", Category: CategoryCatalog, Sentence: "{actor} cargó un modelo 3D de herraje.",
		Fields: hidden("asset_id", "revision_id", "representation", "sha256", "size_bytes", "session_id")},
	{Type: "hardware_asset_revision_derived", Category: CategoryCatalog, Sentence: "{actor} generó una nueva versión de un modelo 3D de herraje.",
		Fields: hidden("asset_id", "revision_id", "revision_number", "source_revision_id", "representation", "sha256", "size_bytes")},
	{Type: "hardware_asset_retired", Category: CategoryCatalog, Sentence: "{actor} retiró un modelo 3D de herraje.", Fields: hidden("asset_id")},
	{Type: "catalog_publication_draft_created", Category: CategoryCatalog, Sentence: "{actor} empezó una versión del catálogo para las tiendas.", Fields: catalogPublicationFields},
	{Type: "catalog_publication_draft_updated", Category: CategoryCatalog, Sentence: "{actor} modificó el borrador del catálogo para las tiendas.", Fields: catalogPublicationFields},
	{Type: "catalog_publication_published", Category: CategoryCatalog, Attention: true, Sentence: "{actor} publicó una versión del catálogo para las tiendas.", Fields: catalogPublicationFields},
	{Type: "store_catalog_copies_decided", Category: CategoryCatalog, Attention: true, Sentence: "{actor} decidió qué muebles copiados son los de la fábrica.", Fields: fields(
		number("linked", "Son de la fábrica"), number("own", "Propios de la tienda"), number("pending", "Sin decidir"), number("catalog_version", "Versión del catálogo"),
		hidden("subscription_id", "publication_id", "module_ids"))},
	{Type: "store_retail_prices_changed", Category: CategoryCatalog, Attention: true, Sentence: "{actor} cambió los precios al público de la tienda.", Fields: storeRetailFields},
	{Type: "store_catalog_product_changed", Category: CategoryCatalog, Sentence: "{actor} cambió cómo presenta la tienda un mueble de la fábrica.", Fields: storeCatalogProductFields},
	{Type: "catalog_publication_retired", Category: CategoryCatalog, Attention: true, Sentence: "{actor} retiró una versión del catálogo para las tiendas.", Fields: catalogPublicationFields},
	{Type: "factory_price_book_draft_created", Category: CategoryCatalog, Sentence: "{actor} empezó una lista de precios para las tiendas.", Fields: factoryPriceBookFields},
	{Type: "factory_price_book_draft_updated", Category: CategoryCatalog, Sentence: "{actor} modificó el borrador de la lista de precios para las tiendas.", Fields: factoryPriceBookFields},
	{Type: "factory_price_book_activated", Category: CategoryCatalog, Attention: true, Sentence: "{actor} activó una lista de precios para las tiendas.", Fields: factoryPriceBookFields},
	{Type: "factory_price_book_retired", Category: CategoryCatalog, Attention: true, Sentence: "{actor} retiró una lista de precios para las tiendas.", Fields: factoryPriceBookFields},
	{Type: "grip_style_created", Category: CategoryCatalog, Sentence: "{actor} creó un estilo de jaladera.", Fields: gripStyleFields},
	{Type: "grip_style_updated", Category: CategoryCatalog, Sentence: "{actor} modificó un estilo de jaladera.", Fields: gripStyleFields},
	{Type: "grip_style_deleted", Category: CategoryCatalog, Sentence: "{actor} eliminó un estilo de jaladera.", Fields: gripStyleFields},

	// --- Ventas ---
	{Type: "project_commercial_status_changed", Category: CategorySales, Sentence: "{actor} cambió el estado comercial de {project}.",
		Fields: fields(enum("commercial_status", "Estado", commercialStatusNames), hidden("project_id", "project_event_id", "project_event"))},
	{Type: "project_delivery_date_committed", Category: CategorySales, Sentence: "{actor} comprometió la fecha de entrega de {project}.",
		Fields: fields(date("date", "Fecha"), date("previous_date", "Fecha anterior"), reason(), hidden("project_id", "project_event_id", "project_event"))},
	{Type: "project_deposit_recorded", Category: CategorySales, Sentence: "{actor} registró un anticipo de {project}.", Fields: paymentFields},
	{Type: "project_payment_recorded", Category: CategorySales, Sentence: "{actor} registró un pago de {project}.", Fields: paymentFields},
	{Type: "project_payment_voided", Category: CategorySales, Attention: true, Sentence: "{actor} anuló un pago de {project}.",
		Fields: fields(enum("kind", "Tipo", paymentKindNames), reason(), hidden("project_id", "payment_id"))},
	{Type: "quote_delivery_requested", Category: CategorySales, Sentence: "{actor} preparó el envío de una cotización de {project}.",
		Fields: fields(number("revision_number", "Revisión"), enum("channel", "Medio", channelNames), hidden("delivery_id", "project_id", "quote_revision_id", "pdf_sha256"))},
	{Type: "quote_delivery_sent", Category: CategorySales, Sentence: "Se envió una cotización de {project}.",
		Fields: fields(number("revision_number", "Revisión"), enum("channel", "Medio", channelNames), hidden("delivery_id", "project_id", "quote_revision_id", "pdf_sha256", "project_event_id"))},
	{Type: "quote_delivery_failed", Category: CategorySales, Attention: true, Sentence: "No se pudo enviar una cotización de {project}.",
		Fields: fields(enum("channel", "Medio", channelNames), hidden("reason", "delivery_id", "project_id", "quote_revision_id"))},
	{Type: "quote_revision_created", Category: CategorySales, Sentence: "{actor} creó una revisión de cotización de {project}.", Fields: quoteRevisionFields},
	{Type: "quote_revision_created_from_design", Category: CategorySales, Sentence: "{actor} actualizó la cotización de {project} con los cambios del diseño.",
		Fields: fields(number("revision_number", "Revisión"), number("item_count", "Muebles"),
			hidden("project_id", "quote_revision_id", "source_quote_revision_id", "design_revision_id", "status",
				"commercial_changes", "manufacturing_changes", "spatial_changes", "incorporated_instance_ids"))},
	{Type: "quote_revision_created_price_refresh", Category: CategorySales, Sentence: "{actor} actualizó los precios de la cotización de {project}.",
		Fields: fields(number("revision_number", "Revisión"), number("previous_sale_total", "Total anterior"), number("new_sale_total", "Total nuevo"), text("currency", "Moneda"),
			hidden("project_id", "quote_revision_id", "source_quote_revision_id", "source_revision_number", "item_count"))},
	{Type: "quote_discount_applied", Category: CategorySales, Sentence: "{actor} cambió el descuento de la cotización de {project}.", Fields: quoteDiscountFields},
	{Type: "quote_discount_requested", Category: CategorySales, Sentence: "{actor} pidió un descuento mayor a su límite para {project}.", Fields: quoteDiscountFields},
	{Type: "quote_discount_approved", Category: CategorySales, Attention: true, Sentence: "{actor} aprobó un descuento para {project}.", Fields: quoteDiscountFields},
	{Type: "quote_discount_rejected", Category: CategorySales, Sentence: "{actor} rechazó un descuento para {project}.", Fields: quoteDiscountFields},
	{Type: "quote_discount_cancelled", Category: CategorySales, Sentence: "{actor} retiró su pedido de descuento para {project}.", Fields: quoteDiscountFields},
	{Type: "quote_revision_published", Category: CategorySales, Sentence: "{actor} publicó una cotización de {project}.",
		Fields: fields(number("revision_number", "Revisión"), date("valid_until", "Válida hasta"), hidden("project_id", "quote_revision_id", "status"))},
	{Type: "quote_revision_accepted", Category: CategorySales, Sentence: "{actor} registró la aceptación de una cotización de {project}.",
		Fields: fields(number("revision_number", "Revisión"), date("valid_until", "Válida hasta"), boolean("accepted_expired", "Estaba vencida"),
			hidden("project_id", "quote_revision_id", "status", "expired_acknowledged"),
			hiddenObject("superseded_quote_revision", "quote_revision_id", "revision_number"))},
	{Type: "quote_revision_superseded", Category: CategorySales, Sentence: "Una cotización de {project} fue reemplazada por otra.",
		Fields: fields(number("revision_number", "Revisión"), hidden("project_id", "quote_revision_id", "status", "superseded_by_quote_rev_id"))},
	{Type: "quote_line_furniture_materialized", Category: CategorySales, Sentence: "{actor} actualizó los muebles de una línea de {project}.",
		Fields: fields(number("quantity", "Cantidad"), hidden("project_id", "quote_line_id", "created_furniture_instance_ids",
			"cancelled_furniture_instance_ids", "unlinked_furniture_instance_ids"))},
	{Type: "customer_notice_requested", Category: CategorySales, Sentence: "{actor} preparó un aviso al cliente de {project}.",
		Fields: fields(enum("channel", "Medio", channelNames), noticeIdentity)},
	{Type: "customer_notice_sent", Category: CategorySales, Sentence: "Se envió un aviso al cliente de {project}.",
		Fields: fields(enum("channel", "Medio", channelNames), noticeIdentity, hidden("reason"))},
	{Type: "customer_notice_failed", Category: CategorySales, Attention: true, Sentence: "No se pudo enviar un aviso al cliente de {project}.",
		Fields: fields(enum("channel", "Medio", channelNames), noticeIdentity, hidden("reason"))},
	{Type: "customer_notice_dismissed", Category: CategorySales, Sentence: "{actor} descartó un aviso al cliente de {project}.", Fields: noticeIdentity},
	{Type: "customer_notice_preference_changed", Category: CategorySales, Sentence: "{actor} cambió si el cliente de {project} recibe avisos.",
		Fields: fields(boolean("enabled", "Recibe avisos"), number("dismissed", "Avisos descartados"), hidden("project_id"))},
	{Type: "customer_notice_settings_changed", Category: CategorySales, Sentence: "{actor} cambió la configuración de avisos a clientes.",
		Fields: fields(boolean("enabled", "Avisos activos"), hidden("version", "order_ready_customized", "installation_customized"))},
	{Type: "warranty_ticket_deleted", Category: CategorySales, Attention: true, Sentence: "{actor} eliminó una garantía de {project}.",
		Fields: fields(text("ticket_number", "Folio"), text("title", "Asunto"), hidden("ticket_id", "project_id", "status"))},

	// --- Diseño y producción ---
	{Type: "design_created", Category: CategoryProduction, Sentence: "{actor} creó un diseño de {project}.",
		Fields: fields(text("name", "Diseño"), hidden("design_id", "project_id", "status", "source_quote_revision_id"))},
	{Type: "sketchup_project_design_bootstrapped", Category: CategoryProduction, Sentence: "{actor} creó {project} y su diseño desde SketchUp.",
		Fields: fields(boolean("customer_created", "Cliente nuevo"), hidden("customer_id", "project_id", "design_id"))},
	{Type: "design_revision_published", Category: CategoryProduction, Sentence: "{actor} publicó una revisión del diseño de {project}.",
		Fields: fields(number("revision_number", "Revisión"), number("item_count", "Muebles"),
			hidden("design_revision_id", "design_id", "project_id", "parent_revision_id", "source_type", "publish_session_id",
				"authoring_client", "sketchup_version", "plugin_version", "hardware_asset_pins"),
			hiddenObject("artifacts", "kind", "sha256", "size_bytes", "content_type"))},
	{Type: "design_revision_approved", Category: CategoryProduction, Sentence: "{actor} aprobó una revisión del diseño de {project}.",
		Fields: fields(number("revision_number", "Revisión"), hidden("design_revision_id", "design_id", "project_id", "source_type"))},
	{Type: "design_working_copy_materials_reconciled", Category: CategoryProduction, Sentence: "{actor} completó materiales del diseño de {project}.",
		Fields: fields(hidden("design_id", "project_id", "furniture_instance_id"), hiddenObject("filled_material_choices", "*"))},
	{Type: "furniture_instance_created", Category: CategoryProduction, Sentence: "{actor} agregó un mueble a {project}.",
		Fields: hidden("furniture_instance_id", "project_id", "origin", "version", "origin_furniture_instance_id")},
	{Type: "furniture_instance_removed", Category: CategoryProduction, Sentence: "{actor} quitó un mueble de {project}.",
		Fields: hidden("furniture_instance_id", "project_id", "last_version", "version")},
	{Type: "project_grip_updated", Category: CategoryProduction, Sentence: "{actor} cambió la jaladera de {project}.",
		Fields: fields(text("grip_style_name", "Jaladera"), enum("grip_zone", "Zona", gripZoneNames), hidden("project_id", "grip_style_id", "grip_version", "previous_version"))},
	{Type: "project_grip_defaults_applied", Category: CategoryProduction, Sentence: "Se aplicaron las jaladeras predeterminadas a {project}.",
		Fields: hidden("project_id", "grip_style_id", "upper_grip_style_id")},
	{Type: "project_furniture_grip_updated", Category: CategoryProduction, Sentence: "{actor} cambió la jaladera de algunos muebles de {project}.",
		Fields: fields(number("furniture_count", "Muebles"), hidden("project_id", "design_id", "source", "system", "profile_id", "placements", "grip_version", "previous_version"),
			hiddenObject("overrides", "furniture_instance_id", "action", "grip_style_id", "overhang_mm"))},
	{Type: "project_grip_refreshed", Category: CategoryProduction, Sentence: "{actor} actualizó la jaladera de {project} a los valores actuales del taller.",
		Fields: hidden("project_id", "grip_style_id", "upper_grip_style_id", "grip_version", "previous_version", "include_overrides", "overrides_refreshed")},
	{Type: "project_dev_mode_marked", Category: CategoryProduction, Sentence: "{actor} marcó {project} como obra de prueba.", Fields: hidden("project_id")},
	{Type: "production_release_created", Category: CategoryProduction, Sentence: "{actor} liberó {project} a producción.",
		Fields: fields(releaseIdentity, number("item_count", "Muebles"), hidden("design_revision_number", "preflight_status", "snapshot_schema_version", "quote_revision_id", "manufacturing_order_id"))},
	{Type: "engineering_started", Category: CategoryProduction, Sentence: "{actor} inició la ingeniería de {project}.", Fields: fields(releaseIdentity, hidden("status"))},
	{Type: "engineering_completed", Category: CategoryProduction, Sentence: "{actor} completó la ingeniería de {project}.",
		Fields: fields(releaseIdentity, hidden("status", "expected_version", "routing_schema_version"))},
	{Type: "release_work_suspended", Category: CategoryProduction, Attention: true, Sentence: "{actor} suspendió el trabajo de {project}.", Fields: releaseWorkDecision},
	{Type: "release_work_resumed", Category: CategoryProduction, Sentence: "{actor} reanudó el trabajo de {project}.", Fields: releaseWorkDecision},
	{Type: "release_work_cancelled", Category: CategoryProduction, Attention: true, Sentence: "{actor} canceló el trabajo de {project}.", Fields: releaseWorkDecision},
}
