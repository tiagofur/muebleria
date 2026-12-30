package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: el taller a cargo de una instalación la trabaja por su asignación
// (#457). El trabajo es el mismo projects.installation; un taller de afuera no
// lee la obra, y la base le da sólo lo que necesita (000238).

func (s *PostgresStore) openInstallationWork(ctx context.Context, orderID string, write bool) (*domain.InstallationWork, error) {
	order, err := s.GetInstallationOrder(ctx, orderID)
	if err != nil {
		return nil, err
	}
	out := &domain.InstallationWork{Order: *order}
	var projectID string
	var job, units []byte
	var physical bool
	if err := s.db(ctx).QueryRow(ctx, `
		SELECT project_id, installation, physical, units, started, completed, COALESCE(customer_name, ''), COALESCE(customer_phone, ''), COALESCE(site_address, '')
		  FROM open_installation_work($1, $2)`, orderID, write).Scan(&projectID, &job, &physical, &units,
		&out.Snapshot.HasInstallationStartedEvent, &out.Snapshot.HasInstallationCompletedEvent, &out.CustomerName, &out.CustomerPhone, &out.SiteAddress); err != nil {
		return nil, installationOrderError(err)
	}
	if len(job) > 0 && string(job) != "null" {
		out.Snapshot.Job = &domain.InstallationJob{}
		if err := json.Unmarshal(job, out.Snapshot.Job); err != nil {
			return nil, fmt.Errorf("error decoding installation: %w", err)
		}
	}
	if err := json.Unmarshal(units, &out.Units); err != nil {
		return nil, fmt.Errorf("error decoding installation units: %w", err)
	}
	for _, unit := range out.Units {
		if physical {
			out.Snapshot.Units = append(out.Snapshot.Units, domain.ModuleUnitExecution{ID: unit.ID, ProjectID: projectID, Status: domain.ModuleUnitStatus(unit.Status)})
		} else {
			out.Snapshot.Items = append(out.Snapshot.Items, domain.ProjectItem{ID: unit.ID, FloorStatus: domain.NormalizeItemFloorStatus(unit.Status)})
		}
	}
	return out, nil
}

func (s *PostgresStore) GetInstallationWork(ctx context.Context, orderID string) (*domain.InstallationWork, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.InstallationWork, error) {
		return s.openInstallationWork(ctx, orderID, false)
	})
}

// MutateInstallationWork is MutateProjectInstallation for the workshop in charge.
// Closing the project is not of the installer.
func (s *PostgresStore) MutateInstallationWork(ctx context.Context, orderID string,
	mutate func(*domain.InstallationSnapshot) (*domain.InstallationMutation, error),
) (*domain.InstallationWork, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.InstallationWork, error) {
		work, err := s.openInstallationWork(ctx, orderID, true)
		if err != nil {
			return nil, err
		}
		mutation, err := mutate(&work.Snapshot)
		if err != nil {
			return nil, err
		}
		if mutation.Job == nil || mutation.ClosesProject {
			return nil, domain.ErrInstallationWorkClosed
		}
		job, err := json.Marshal(mutation.Job)
		if err != nil {
			return nil, err
		}
		events := mutation.Events
		if events == nil {
			events = []domain.ProjectEvent{}
		}
		raw, err := json.Marshal(events)
		if err != nil {
			return nil, err
		}
		if _, err := s.db(ctx).Exec(ctx, `SELECT save_installation_work($1, $2::jsonb, $3::jsonb)`, orderID, string(job), string(raw)); err != nil {
			return nil, installationOrderError(err)
		}
		return s.openInstallationWork(ctx, orderID, false)
	})
}

func (s *PostgresStore) InstallInstallationUnits(ctx context.Context, orderID string, unitIDs []string) (*domain.InstallationWork, error) {
	if len(unitIDs) == 0 {
		return nil, errors.New("no units to install")
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.InstallationWork, error) {
		// Not of this workshop is not found, before it is not in charge.
		if _, err := s.GetInstallationOrder(ctx, orderID); err != nil {
			return nil, err
		}
		if _, err := s.db(ctx).Exec(ctx, `SELECT install_installation_units($1, $2)`, orderID, unitIDs); err != nil {
			return nil, installationOrderError(err)
		}
		return s.openInstallationWork(ctx, orderID, false)
	})
}
