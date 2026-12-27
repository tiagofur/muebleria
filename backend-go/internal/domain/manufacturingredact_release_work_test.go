package domain

import "testing"

// #741: the selling organization learns that the work is stopped, not why nor
// by whom.
func TestRedactProjectManufacturing_ReleaseWorkKeepsOnlyTheState(t *testing.T) {
	original := &ReleaseWorkState{
		ReleaseID: "rel-1", ReleaseNumber: 1, Status: ReleaseWorkSuspended, Version: 2,
		LastDecision: &ReleaseWorkDecision{Action: ReleaseWorkSuspend, Reason: "interno", DecidedByName: "Ana"},
	}
	p := &Project{ReleaseWork: original}
	RedactProjectManufacturing(p)
	if p.ReleaseWork == nil || p.ReleaseWork.Status != ReleaseWorkSuspended || p.ReleaseWork.ReleaseNumber != 1 {
		t.Fatalf("the state must stay visible: %+v", p.ReleaseWork)
	}
	if p.ReleaseWork.LastDecision != nil {
		t.Fatalf("the internal decision leaked: %+v", p.ReleaseWork.LastDecision)
	}
	if original.LastDecision == nil {
		t.Fatal("redaction must not mutate the shared state")
	}
}
