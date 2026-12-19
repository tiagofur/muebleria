package domain

import (
	"strings"
	"testing"
	"time"
)

// #1834 M9: closed visits and incidents are history (only photos are
// appended) and their creation instants are server-owned.

func closedInstallationJob() *InstallationJob {
	created := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	return &InstallationJob{
		ID:        "job-1",
		ProjectID: "p-1",
		Visits: []InstallationVisit{{
			ID: "v-1", Date: "2026-12-01", Crew: []string{"Ana"}, Notes: "montado",
			PhotoIDs: []string{"ph-1"}, Status: InstallationVisitCompleted,
			Result: InstallationVisitResultFinished, CreatedAt: created,
		}},
		FieldIssues: []FieldIssue{{
			ID: "i-1", Description: "frente rayado", Status: FieldIssueVerified,
			ResolutionNotes: "cambiado", ReportedAt: created,
		}},
	}
}

func cloneJob(j *InstallationJob) *InstallationJob {
	out := *j
	out.Visits = append([]InstallationVisit(nil), j.Visits...)
	out.FieldIssues = append([]FieldIssue(nil), j.FieldIssues...)
	for i := range out.Visits {
		out.Visits[i].PhotoIDs = append([]string(nil), j.Visits[i].PhotoIDs...)
	}
	return &out
}

func TestInstallation_ClosedVisitAndIssueAreAppendOnly(t *testing.T) {
	prev := closedInstallationJob()

	edited := cloneJob(prev)
	edited.Visits[0].Notes = "otra cosa"
	if err := ValidateInstallationJobTransition(prev, edited); err == nil || !strings.Contains(err.Error(), "v-1") {
		t.Fatalf("editing a completed visit must be refused, got %v", err)
	}

	edited = cloneJob(prev)
	edited.FieldIssues[0].ResolutionNotes = "reescrito"
	if err := ValidateInstallationJobTransition(prev, edited); err == nil || !strings.Contains(err.Error(), "i-1") {
		t.Fatalf("editing a verified incident must be refused, got %v", err)
	}

	dropped := cloneJob(prev)
	dropped.Visits[0].PhotoIDs = nil
	if err := ValidateInstallationJobTransition(prev, dropped); err == nil {
		t.Fatal("removing a photo from a completed visit must be refused")
	}

	appended := cloneJob(prev)
	appended.Visits[0].PhotoIDs = append(appended.Visits[0].PhotoIDs, "ph-2")
	if err := ValidateInstallationJobTransition(prev, appended); err != nil {
		t.Fatalf("appending a photo to a completed visit is allowed: %v", err)
	}

	reopened := cloneJob(prev)
	reopened.FieldIssues[0].Status = FieldIssueOpen
	reopened.FieldIssues[0].ResolutionNotes = ""
	if err := ValidateInstallationJobTransition(prev, reopened); err != nil {
		t.Fatalf("reopening a verified incident is a legal transition: %v", err)
	}
}

func TestInstallation_ServerOwnsCreationInstants(t *testing.T) {
	prev := closedInstallationJob()
	now := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	forged := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

	next := cloneJob(prev)
	next.Visits[0].CreatedAt = forged
	next.FieldIssues[0].ReportedAt = forged
	next.Visits = append(next.Visits, InstallationVisit{ID: "v-2", Date: "2026-12-20", Crew: []string{"Ana"}, Status: InstallationVisitScheduled, CreatedAt: forged})
	next.FieldIssues = append(next.FieldIssues, FieldIssue{ID: "i-2", Description: "falta tirador", Status: FieldIssueOpen, ReportedAt: forged})

	StampInstallationServerFields(prev, next, now)
	if !next.Visits[0].CreatedAt.Equal(prev.Visits[0].CreatedAt) || !next.FieldIssues[0].ReportedAt.Equal(prev.FieldIssues[0].ReportedAt) {
		t.Fatal("existing records keep their stored creation instant")
	}
	if !next.Visits[1].CreatedAt.Equal(now) || !next.FieldIssues[1].ReportedAt.Equal(now) {
		t.Fatal("new records are stamped by the server, not the client")
	}
	if err := ValidateInstallationJobTransition(prev, next); err != nil {
		t.Fatalf("a forged instant on a closed record is overwritten, not refused: %v", err)
	}
}
