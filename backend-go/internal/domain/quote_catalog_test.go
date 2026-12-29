package domain_test

import (
	"slices"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func TestPublishedQuoteOptions(t *testing.T) {
	option := func(id, kind, code string) domain.CatalogPublicationOption {
		return domain.CatalogPublicationOption{ID: id, Kind: kind, Code: code}
	}
	store := domain.CatalogPublicationManifest{Options: []domain.CatalogPublicationOption{
		option("mine-white", "board", "BLANCO"), option("mine-own", "board", "PROPIO"), option("mine-tray", "hardware", "CUBIERTERO"), option("mine-oak", "board", "ROBLE")}}
	published := domain.CatalogPublicationManifest{Options: []domain.CatalogPublicationOption{
		option("white", "board", "BLANCO"), option("oak", "board", "ROBLE"), option("tray", "hardware", "CUBIERTERO"), option("hidden", "hardware", "PROPIO")}}
	product := domain.CatalogPublicationProduct{Choices: []domain.CatalogPublicationChoice{
		{Role: "CUERPO", Kind: "board", Required: true, OptionIDs: []string{"white"}},
		{Role: "INSERTO", Kind: "hardware", OptionIDs: []string{"tray"}},
		{Role: "JALADERA", Kind: "hardware", Required: true, OptionIDs: []string{"tray"}}}}
	for name, tc := range map[string]struct {
		choices map[string]string
		want    []domain.QuoteCatalogOption
		ok      bool
	}{
		"nothing to choose":           {nil, []domain.QuoteCatalogOption{}, true},
		"with the ids of the factory": {map[string]string{"CUERPO": "mine-white", "Inserto": "mine-tray"}, []domain.QuoteCatalogOption{{Role: "CUERPO", OptionID: "white"}, {Role: "Inserto", OptionID: "tray"}}, true},
		"one drawer with another":     {map[string]string{"INSERTO@1": "mine-tray"}, []domain.QuoteCatalogOption{{Role: "INSERTO@1", OptionID: "tray"}}, true},
		"left out":                    {map[string]string{"INSERTO": domain.AccessoryChoiceNone}, []domain.QuoteCatalogOption{{Role: "INSERTO", OptionID: domain.AccessoryChoiceNone}}, true},
		"left out and required":       {map[string]string{"JALADERA": domain.AccessoryChoiceNone}, nil, false},
		"only of the store":           {map[string]string{"CUERPO": "mine-own"}, nil, false},
		"published for another":       {map[string]string{"CUERPO": "mine-oak"}, nil, false},
		"another kind":                {map[string]string{"INSERTO": "mine-white"}, nil, false},
		"the role of a board":         {map[string]string{"cuerpo": "mine-white"}, nil, false},
		"a role that is not there":    {map[string]string{"FRENTE": "mine-white"}, nil, false},
		"an unknown option":           {map[string]string{"CUERPO": "nobody"}, nil, false},
	} {
		got, ok := domain.PublishedQuoteOptions(store, published, product, tc.choices)
		if ok != tc.ok || !slices.Equal(got, tc.want) {
			t.Errorf("%s = %v %v want %v %v", name, got, ok, tc.want, tc.ok)
		}
	}
}
