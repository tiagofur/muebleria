package api

import (
	"net/http"

	"github.com/tiagofur/muebles-backend/internal/health"
)

type healthResponse struct {
	Status     health.Status            `json:"status"`
	Components map[string]health.Status `json:"components,omitempty"`
}

// registerHealthRoutes declares the unauthenticated probes (#461). Live says
// that the process answers and never touches a dependency: restarting it does
// not repair a database. Ready says whether it can do its work. /api/health is
// the original name of live, kept for the deployed probes.
func registerHealthRoutes(server *Server, mux *http.ServeMux) {
	live := func(w http.ResponseWriter, _ *http.Request) {
		respondWithHealth(w, http.StatusOK, healthResponse{Status: health.StatusOK})
	}
	mux.HandleFunc("GET /api/health", live)
	mux.HandleFunc("GET /api/health/live", live)
	mux.HandleFunc("GET /api/health/ready", func(w http.ResponseWriter, _ *http.Request) {
		if server.Health == nil {
			respondWithHealth(w, http.StatusServiceUnavailable, healthResponse{Status: health.StatusUnavailable})
			return
		}
		report := server.Health.Report()
		response := healthResponse{Status: report.Status, Components: map[string]health.Status{}}
		for _, component := range report.Components {
			response.Components[component.Name] = component.Status
		}
		code := http.StatusOK
		if report.Status == health.StatusUnavailable {
			code = http.StatusServiceUnavailable
		}
		respondWithHealth(w, code, response)
	})
}

func respondWithHealth(w http.ResponseWriter, code int, response healthResponse) {
	w.Header().Set("Cache-Control", "no-store")
	respondWithJSON(w, code, response)
}
