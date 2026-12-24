package config

import (
	"context"
	"fmt"
	"net"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AddressLookupTimeout bounds each host name lookup of CheckSharedAddresses.
const AddressLookupTimeout = 2 * time.Second

// LookupFunc resolves a host name, like net.Resolver.LookupHost.
type LookupFunc func(ctx context.Context, host string) ([]string, error)

// CheckSharedAddresses resolves the hosts of the network connections (owner
// answer G5). Two entries that reach the same IP address draw a warning: they
// may be one converter written twice, and two masters on one line collide. A
// host that cannot be looked up within timeout draws a note. Neither stops the
// collector. A nil lookup uses the system resolver.
func (c *Config) CheckSharedAddresses(ctx context.Context, lookup LookupFunc, timeout time.Duration) (warnings, notes []string) {
	if lookup == nil {
		lookup = net.DefaultResolver.LookupHost
	}
	var network []Connection
	for _, cn := range c.Connections {
		if cn.Type == TypeModbusTCP || cn.Type == TypeModbusRTUOverTCP {
			network = append(network, cn)
		}
	}
	if len(network) < 2 {
		return nil, nil
	}
	found := make([][]string, len(network))
	failed := make([]bool, len(network))
	var wg sync.WaitGroup
	for i, cn := range network {
		host := strings.Trim(strings.TrimSpace(cn.Host), "[]")
		if ip := net.ParseIP(host); ip != nil {
			found[i] = []string{ip.String()}
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			addrs, err := lookupWithin(ctx, lookup, host, timeout)
			if err != nil || len(addrs) == 0 {
				failed[i] = true
				return
			}
			for _, a := range addrs {
				if ip := net.ParseIP(a); ip != nil {
					a = ip.String()
				}
				found[i] = append(found[i], a)
			}
		}()
	}
	wg.Wait()

	byAddr := map[string][]int{}
	for i, addrs := range found {
		slices.Sort(addrs)
		for _, a := range slices.Compact(addrs) {
			byAddr[a] = append(byAddr[a], i)
		}
		if failed[i] {
			notes = append(notes, fmt.Sprintf("connection %q: the host name could not be looked up, so it was not compared with the others", network[i].ID))
		}
	}
	seen := map[string]bool{}
	for _, group := range byAddr {
		if len(group) < 2 {
			continue
		}
		names := make([]string, len(group))
		for k, i := range group {
			names[k] = strconv.Quote(network[i].ID) + " (port " + strconv.Itoa(network[i].Port) + ")"
		}
		msg := "connections " + strings.Join(names, " and ") +
			" point to the same IP address; check that they are not one converter or gateway written twice"
		if !seen[msg] {
			seen[msg] = true
			warnings = append(warnings, msg)
		}
	}
	slices.Sort(warnings)
	return warnings, notes
}

// lookupWithin returns after timeout even if the lookup ignores its context.
func lookupWithin(ctx context.Context, lookup LookupFunc, host string, timeout time.Duration) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	type result struct {
		addrs []string
		err   error
	}
	ch := make(chan result, 1)
	go func() {
		a, err := lookup(ctx, host)
		ch <- result{a, err}
	}()
	select {
	case r := <-ch:
		return r.addrs, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
