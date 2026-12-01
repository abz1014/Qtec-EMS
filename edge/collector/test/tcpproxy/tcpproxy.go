// Package tcpproxy provides a toggleable TCP proxy used by integration tests
// to simulate a database outage without stopping the database.
package tcpproxy

import (
	"io"
	"net"
	"sync"
)

// Proxy forwards TCP connections from its listen address to a target.
type Proxy struct {
	ln     net.Listener
	target string

	mu      sync.Mutex
	enabled bool
	closed  bool
	conns   map[net.Conn]struct{}

	wg sync.WaitGroup
}

// Start begins listening on listen and forwarding to target. The proxy starts enabled.
func Start(listen, target string) (*Proxy, error) {
	ln, err := net.Listen("tcp", listen)
	if err != nil {
		return nil, err
	}
	p := &Proxy{ln: ln, target: target, enabled: true, conns: map[net.Conn]struct{}{}}
	p.wg.Add(1)
	go p.acceptLoop()
	return p, nil
}

// Addr returns the actual bound address.
func (p *Proxy) Addr() string { return p.ln.Addr().String() }

// Enabled reports whether the proxy is forwarding traffic.
func (p *Proxy) Enabled() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.enabled
}

// SetEnabled toggles forwarding. Disabling closes all proxied connections
// immediately and makes new connections be accepted and closed at once.
func (p *Proxy) SetEnabled(on bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.enabled = on
	if !on {
		p.closeAllLocked()
	}
}

// Close stops the listener, closes all connections and waits for goroutines.
func (p *Proxy) Close() error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	p.enabled = false
	err := p.ln.Close()
	p.closeAllLocked()
	p.mu.Unlock()
	p.wg.Wait()
	return err
}

func (p *Proxy) closeAllLocked() {
	for c := range p.conns {
		_ = c.Close()
		delete(p.conns, c)
	}
}

// track registers conns unless the proxy is disabled/closed; reports success.
func (p *Proxy) track(cs ...net.Conn) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.enabled || p.closed {
		return false
	}
	for _, c := range cs {
		p.conns[c] = struct{}{}
	}
	return true
}

func (p *Proxy) untrack(cs ...net.Conn) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, c := range cs {
		delete(p.conns, c)
	}
}

func (p *Proxy) acceptLoop() {
	defer p.wg.Done()
	for {
		c, err := p.ln.Accept()
		if err != nil {
			p.mu.Lock()
			closed := p.closed
			p.mu.Unlock()
			if closed {
				return
			}
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			return
		}
		if !p.Enabled() {
			_ = c.Close()
			continue
		}
		p.wg.Add(1)
		go p.handle(c)
	}
}

func (p *Proxy) handle(client net.Conn) {
	defer p.wg.Done()
	// Register the client first so a disable during dial closes it.
	if !p.track(client) {
		_ = client.Close()
		return
	}
	upstream, err := net.Dial("tcp", p.target)
	if err != nil {
		p.untrack(client)
		_ = client.Close()
		return
	}
	if !p.track(upstream) {
		p.untrack(client)
		_ = client.Close()
		_ = upstream.Close()
		return
	}
	var wg sync.WaitGroup
	wg.Add(2)
	pipe := func(dst, src net.Conn) {
		defer wg.Done()
		_, _ = io.Copy(dst, src)
		// Either direction ending tears down both sides.
		_ = dst.Close()
		_ = src.Close()
	}
	go pipe(upstream, client)
	go pipe(client, upstream)
	wg.Wait()
	p.untrack(client, upstream)
}
