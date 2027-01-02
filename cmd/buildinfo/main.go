package main

import (
	"context"
	"fmt"
	"log"

	"karte/internal/buildinfo"
)

func main() {
	flags, err := buildinfo.LinkFlags(context.Background())
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(flags)
}
