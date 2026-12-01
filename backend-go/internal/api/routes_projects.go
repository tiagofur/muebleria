package api

import (
	"net/http"
)

// Contrato: proyectos/cotizaciones CRUD, bootstrap-design, identidad
// FurnitureInstance (#385) y relación QuoteLine (#386).
func registerProjectRoutes(server *Server, mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	// Proyectos y cotizaciones
	mux.Handle("POST /api/projects:bootstrap-design", noStoreMiddleware(authMW(server.RequireIdempotency("project.bootstrap-design", http.HandlerFunc(server.HandleProjectDesignBootstrap)))))
	mux.Handle("GET /api/projects", authMW(http.HandlerFunc(server.HandleProjects)))
	mux.Handle("POST /api/projects", authMW(http.HandlerFunc(server.HandleProjects)))
	// #642 / 2A: batch read model for project commercial summaries in Cotizaciones list.
	mux.Handle("GET /api/projects/commercial-summaries", authMW(http.HandlerFunc(server.HandleProjectCommercialSummaries)))
	mux.Handle("GET /api/projects/{id}", authMW(http.HandlerFunc(server.HandleProjectByID)))
	mux.Handle("PUT /api/projects/{id}", authMW(server.requireProjectInlineUpdateIdempotency(http.HandlerFunc(server.HandleProjectByID))))
	mux.Handle("DELETE /api/projects/{id}", authMW(http.HandlerFunc(server.HandleProjectByID)))

	// Project furniture identity (#385 / DT-1, ADR-0003): stable per-unit
	// identity owned by exactly one project. Create is retry-safe through the
	// durable idempotency receipt; removal is the terminal lifecycle command
	// under optimistic concurrency.
	mux.Handle("GET /api/projects/{projectId}/furniture-instances", authMW(http.HandlerFunc(server.HandleProjectFurnitureInstances)))
	// Agarre del proyecto (#1532, ADR-0009 Amendment 1 A2.3/A7): leer y
	// cambiar el estilo del proyecto, la excepción por mueble en una
	// operación y el «Actualizar a los valores actuales del taller».
	mux.Handle("GET /api/projects/{projectId}/grip", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectGrip))))
	// #1665 PS-2 (ADR-0011): the read-only plan scene — the draft from the
	// Proyectar plan or the exact pinned design revision (never latest).
	mux.Handle("GET /api/projects/{projectId}/plan-scene", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectPlanScene))))
	mux.Handle("PUT /api/projects/{projectId}/grip", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectGrip))))
	mux.Handle("PUT /api/projects/{projectId}/grip/furniture", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectFurnitureGrip))))
	mux.Handle("POST /api/projects/{projectId}/grip:refresh", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectGripRefresh))))
	// #1647: server-authored commercial commands. Event id, actor and audit
	// come from the server; a retry with the same Idempotency-Key replays.
	mux.Handle("POST /api/projects/{projectId}/deposits", noStoreMiddleware(authMW(server.RequireIdempotency("project.record-deposit", http.HandlerFunc(server.HandleRecordProjectDeposit)))))
	mux.Handle("POST /api/projects/{projectId}/commercial-status", noStoreMiddleware(authMW(server.RequireIdempotency("project.set-commercial-status", http.HandlerFunc(server.HandleSetProjectCommercialStatus)))))
	mux.Handle("POST /api/projects/{projectId}/delivery-commitment", noStoreMiddleware(authMW(server.RequireIdempotency("project.commit-delivery-date", http.HandlerFunc(server.HandleCommitProjectDeliveryDate)))))
	// #1649: payment ledger (append-only), voids, balance and receivables.
	mux.Handle("GET /api/projects/receivables", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectReceivables))))
	mux.Handle("GET /api/projects/{projectId}/payments", noStoreMiddleware(authMW(http.HandlerFunc(server.HandleProjectPaymentSummary))))
	mux.Handle("POST /api/projects/{projectId}/payments", noStoreMiddleware(authMW(server.RequireIdempotency("project.record-payment", http.HandlerFunc(server.HandleRecordProjectPayment)))))
	mux.Handle("POST /api/projects/{projectId}/payments/{paymentId}/void", noStoreMiddleware(authMW(server.RequireIdempotency("project.void-payment", http.HandlerFunc(server.HandleVoidProjectPayment)))))
	mux.Handle("POST /api/projects/{projectId}/furniture-instances", authMW(server.RequireIdempotency("project.create-furniture-instance", http.HandlerFunc(server.HandleProjectFurnitureInstances))))
	mux.Handle("POST /api/projects/{projectId}/furniture-instances/{instanceCommand...}", authMW(server.RequireIdempotency("project.duplicate-furniture-instance", projectFurnitureInstanceCommandRouter(map[string]http.Handler{
		"duplicate": http.HandlerFunc(server.HandleFurnitureInstanceDuplicate),
	}))))
	mux.Handle("POST /api/furniture-instances/{instanceCommand...}", authMW(server.RequireIdempotency("project.remove-furniture-instance", furnitureInstanceCommandRouter(map[string]http.Handler{
		"remove": http.HandlerFunc(server.HandleFurnitureInstanceRemove),
	}))))

	// QuoteLine ↔ FurnitureInstance (#386 / DT-2, ADR-0003): the explicit
	// relation answering which physical units a quote line represents, plus
	// the idempotent :materialize command converging those units to the
	// commercial quantity. Accepted/produced quotes reject materialization
	// changes with a typed conflict — later changes need a new revision.
	mux.Handle("GET /api/projects/{projectId}/quote-lines/{quoteLineId}/furniture-instances", authMW(http.HandlerFunc(server.HandleQuoteLineFurnitureInstances)))
	mux.Handle("POST /api/projects/{projectId}/quote-lines/{quoteLineCommand...}", authMW(server.RequireIdempotency("project.materialize-quote-line-furniture", quoteLineCommandRouter(map[string]http.Handler{
		"materialize": http.HandlerFunc(server.HandleQuoteLineMaterialize),
	}))))
}
