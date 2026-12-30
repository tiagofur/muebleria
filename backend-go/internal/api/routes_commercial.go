package api

import (
	"net/http"
)

// Contrato: ciclo comercial — reconciliación (#393), requote (#394),
// QuoteRevisions (#571), proyección comercial (#677) y furniture workspace (#500).
func registerCommercialRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	// #393 / DT-9: QuoteRevision ↔ DesignRevision reconciliation by FurnitureInstance.
	// Pure deterministic comparison returning structured differences and summary counts.
	mux.Handle("POST /api/projects/{projectId}/reconciliation", authMW(http.HandlerFunc(server.HandleProjectReconciliation)))

	// #394 / DT-10: explicit re-quote workflow. The response of a lost
	// request is replayed by the durable idempotency receipt — a retry never
	// mints a second revision. Classification is computed server-side; the
	// accepted source revision is never rewritten.
	mux.Handle("POST /api/projects/{projectId}/quote-revisions:requote", authMW(server.RequireIdempotency("quote.requote", http.HandlerFunc(server.HandleProjectQuoteRequote))))
	// #500 / WEB-DT-1: immutable QuoteRevision read model (with per-unit
	// commercial items) that powers the exact commercial context selector of
	// the Project Furniture matrix. Read-only.
	mux.Handle("GET /api/projects/{projectId}/quote-revisions", authMW(http.HandlerFunc(server.HandleProjectQuoteRevisions)))
	// #642 -> #677: non-binding commercial projection for the exact mutable
	// Design working copy. no-store prevents a previous model/version total
	// from being presented as current after authoring mutations.
	mux.Handle("GET /api/projects/{projectId}/designs/{designId}/commercial-projection", noStoreMiddleware(consistentReleaseCatalogMiddleware(authMW(http.HandlerFunc(server.HandleDesignCommercialProjection)))))
	// #571 / WEB-DT-4: commercial QuoteRevision lifecycle. The canonical Q1
	// entry converts the project's editable commercial state into the first
	// immutable draft revision — the server builds the whole snapshot
	// (materialization convergence included), the client sends no commercial
	// payload. Q1-only by contract: subsequent revisions come from requote.
	mux.Handle("POST /api/projects/{projectId}/quote-revisions", noStoreMiddleware(authMW(server.RequireIdempotency("quote.create-revision", http.HandlerFunc(server.HandleCreateInitialQuoteRevision)))))
	mux.Handle("POST /api/projects/{projectId}/designs/{designId}/quote-revisions", noStoreMiddleware(authMW(server.RequireIdempotency("quote.create-design-revision", http.HandlerFunc(server.HandleCreateInitialDesignQuoteRevision)))))
	// #571 / WEB-DT-4: explicit lifecycle commands on an EXACT revision —
	// publish (draft→published) and accept (published→accepted, atomically
	// superseding the previously accepted revision of the project in the same
	// transaction). Exact IDs only; never "latest". Each command carries its
	// own idempotency scope so a retry replays the same transition.
	mux.Handle("POST /api/projects/{projectId}/quote-revisions/{quoteRevisionCommand...}", noStoreMiddleware(authMW(quoteRevisionCommandRouter(map[string]http.Handler{
		"publish": server.RequireIdempotency("quote.publish-revision", http.HandlerFunc(server.HandleQuoteRevisionPublish)),
		"accept":  server.RequireIdempotency("quote.accept-revision", http.HandlerFunc(server.HandleQuoteRevisionAccept)),
		// #1662: price-only requote — read-only preview, and the explicit
		// command (idempotent: a lost response replays, never a second
		// revision).
		"price-refresh-preview": http.HandlerFunc(server.HandleQuotePriceRefreshPreview),
		"price-refresh":         server.RequireIdempotency("quote.price-refresh", http.HandlerFunc(server.HandleQuotePriceRefresh)),
		// #455: discount of a store, within the limit of the position or as a
		// request that somebody else decides.
		"discount-preview": http.HandlerFunc(server.HandlePreviewQuoteDiscount),
		"discount":         server.RequireIdempotency("quote.discount", http.HandlerFunc(server.HandleQuoteDiscount)),
		// #1650: send the exact revision to the customer (recipient from the
		// stored customer contact, never from the request).
		"send-email":       server.RequireIdempotency("quote.send-email", http.HandlerFunc(server.HandleSendQuoteEmail)),
		"prepare-whatsapp": server.RequireIdempotency("quote.prepare-whatsapp", http.HandlerFunc(server.HandlePrepareQuoteWhatsApp)),
	}))))
	mux.Handle("GET /api/projects/{projectId}/quote-deliveries", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleListQuoteDeliveries))))
	mux.Handle("POST /api/projects/{projectId}/quote-deliveries/{quoteDeliveryCommand...}", noStoreMiddleware(authMW(colonCommandRouter("quoteDeliveryCommand", "quoteDeliveryId", map[string]http.Handler{
		"confirm": server.RequireIdempotency("quote.confirm-delivery", http.HandlerFunc(server.HandleConfirmQuoteDelivery)),
	}))))
	// #1691: customer notices — the organization's templates and the
	// project's milestone notices (sent with one click by the seller).
	mux.Handle("GET /api/customer-notices/settings", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleGetCustomerNoticeSettings))))
	mux.Handle("PUT /api/customer-notices/settings", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleSaveCustomerNoticeSettings))))
	mux.Handle("POST /api/customer-notices/settings:preview", noStoreMiddleware(authMW(http.HandlerFunc(server.HandlePreviewCustomerNoticeTemplate))))
	mux.Handle("GET /api/projects/{projectId}/customer-notices", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleListProjectCustomerNotices))))
	mux.Handle("PUT /api/projects/{projectId}/customer-notices/preference", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleSetProjectCustomerNoticePreference))))
	mux.Handle("POST /api/projects/{projectId}/customer-notices/{customerNoticeCommand...}", noStoreMiddleware(authMW(colonCommandRouter("customerNoticeCommand", "customerNoticeId", map[string]http.Handler{
		"send":    server.RequireIdempotency("customer-notice.send", http.HandlerFunc(server.HandleSendProjectCustomerNotice)),
		"dismiss": server.RequireIdempotency("customer-notice.dismiss", http.HandlerFunc(server.HandleDismissProjectCustomerNotice)),
		// #1691 fase 2: WhatsApp prellenado + «Ya lo envié».
		"prepare-whatsapp": server.RequireIdempotency("customer-notice.prepare-whatsapp", http.HandlerFunc(server.HandlePrepareProjectCustomerNoticeWhatsApp)),
		"confirm-whatsapp": server.RequireIdempotency("customer-notice.confirm-whatsapp", http.HandlerFunc(server.HandleConfirmProjectCustomerNoticeWhatsApp)),
	}))))
	// #500 / WEB-DT-1: authoritative contextual projection of the Project
	// Furniture matrix (placed/pending, commercial grouping provenance,
	// server actions and exact contextual release). Read-only.
	mux.Handle("POST /api/projects/{projectId}/furniture-workspace", authMW(http.HandlerFunc(server.HandleProjectFurnitureWorkspace)))
}
