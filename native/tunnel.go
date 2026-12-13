package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/bits"
	"net"
	"net/http"
	"os"
	"strings"
	"syscall"
	"time"
)

// All outbound sockets, including DNS, use the same source address and Winsock IP_UNICAST_IF.
type config struct {
	Alias, Source, DNS, Target, TLSName, Secret string
	Index                                       int
}

var cfg config

func check() error {
	nic, e := net.InterfaceByIndex(cfg.Index)
	if e != nil || nic.Name != cfg.Alias || nic.Flags&net.FlagUp == 0 {
		return errors.New("tunnel offline")
	}
	addrs, e := nic.Addrs()
	if e != nil {
		return e
	}
	for _, addr := range addrs {
		ip, _, _ := net.ParseCIDR(addr.String())
		if ip.String() == cfg.Source {
			return nil
		}
	}
	return errors.New("tunnel address changed")
}
func pinned(ctx context.Context, network, addr string) (net.Conn, error) {
	if e := check(); e != nil {
		return nil, e
	}
	host, _, e := net.SplitHostPort(addr)
	if e != nil || net.ParseIP(host).To4() == nil {
		return nil, errors.New("IPv4 endpoint required")
	}
	ip := net.ParseIP(cfg.Source)
	var local net.Addr = &net.TCPAddr{IP: ip}
	if strings.HasPrefix(network, "udp") {
		network = "udp4"
		local = &net.UDPAddr{IP: ip}
	} else {
		network = "tcp4"
	}
	d := net.Dialer{LocalAddr: local, Timeout: 6 * time.Second, Control: func(_, _ string, raw syscall.RawConn) error {
		var opt error
		err := raw.Control(func(fd uintptr) {
			opt = syscall.SetsockoptInt(syscall.Handle(fd), syscall.IPPROTO_IP, 31, int(bits.ReverseBytes32(uint32(cfg.Index))))
		})
		if err != nil {
			return err
		}
		return opt
	}}
	return d.DialContext(ctx, network, addr)
}
func dial(ctx context.Context, _, addr string) (net.Conn, error) {
	host, port, e := net.SplitHostPort(addr)
	if e != nil {
		return nil, e
	}
	if net.ParseIP(host) != nil {
		return pinned(ctx, "tcp4", addr)
	}
	// Explicit Go DNS resolver excludes Windows' shared DNS client and physical interfaces.
	resolver := net.Resolver{PreferGo: true, StrictErrors: true, Dial: func(c context.Context, n, _ string) (net.Conn, error) {
		return pinned(c, n, net.JoinHostPort(cfg.DNS, "53"))
	}}
	ips, e := resolver.LookupIP(ctx, "ip4", strings.TrimSuffix(host, ".")+".")
	if e != nil {
		return nil, e
	}
	for _, ip := range ips {
		var conn net.Conn
		conn, e = pinned(ctx, "tcp4", net.JoinHostPort(ip.String(), port))
		if e == nil {
			return conn, nil
		}
	}
	return nil, errors.New("no reachable VPN address")
}
func pump(a, b net.Conn, reader io.Reader) {
	defer a.Close()
	defer b.Close()
	done := make(chan struct{}, 1)
	go func() { io.Copy(b, reader); done <- struct{}{} }()
	go func() { io.Copy(a, b); done <- struct{}{} }()
	<-done
}
func main() {
	input := bufio.NewReader(os.Stdin)
	line, e := input.ReadBytes('\n')
	if e != nil || json.Unmarshal(line, &cfg) != nil || check() != nil || net.ParseIP(cfg.DNS).To4() == nil {
		os.Exit(2)
	}
	listener, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		os.Exit(3)
	}
	fmt.Println(listener.Addr().(*net.TCPAddr).Port)
	go func() { io.Copy(io.Discard, input); os.Exit(0) }()
	go func() {
		for range time.Tick(350 * time.Millisecond) {
			if check() != nil {
				os.Exit(4)
			}
		}
	}()
	if cfg.Target != "" {
		for {
			c, e := listener.Accept()
			if e != nil {
				return
			}
			go func(c net.Conn) {
				ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
				defer cancel()
				remote, e := dial(ctx, "tcp", cfg.Target)
				if e != nil {
					c.Close()
					return
				}
				if cfg.TLSName != "" {
					secure := tls.Client(remote, &tls.Config{ServerName: cfg.TLSName, MinVersion: tls.VersionTLS12})
					if secure.HandshakeContext(ctx) != nil {
						remote.Close()
						c.Close()
						return
					}
					remote = secure
				}
				pump(c, remote, c)
			}(c)
		}
	}
	transport := &http.Transport{DialContext: dial, ResponseHeaderTimeout: 20 * time.Second}
	expected := "Basic " + base64.StdEncoding.EncodeToString([]byte("dock:"+cfg.Secret))
	server := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Proxy-Authorization")), []byte(expected)) != 1 {
			w.Header().Set("Proxy-Authenticate", "Basic realm=\"PM-Dock\"")
			w.WriteHeader(407)
			return
		}
		if r.Method == "CONNECT" {
			ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
			defer cancel()
			remote, e := dial(ctx, "tcp", r.Host)
			if e != nil {
				http.Error(w, "VPN unavailable", 502)
				return
			}
			c, rw, e := w.(http.Hijacker).Hijack()
			if e != nil {
				remote.Close()
				return
			}
			fmt.Fprint(rw, "HTTP/1.1 200 Connection established\r\n\r\n")
			rw.Flush()
			pump(c, remote, rw.Reader)
			return
		}
		if r.URL.Scheme != "http" || r.URL.Host == "" {
			http.Error(w, "absolute HTTP URL required", 400)
			return
		}
		r.RequestURI = ""
		r.Header.Del("Proxy-Authorization")
		r.Header.Del("Proxy-Connection")
		res, e := transport.RoundTrip(r)
		if e != nil {
			http.Error(w, "VPN unavailable", 502)
			return
		}
		defer res.Body.Close()
		for k, values := range res.Header {
			for _, v := range values {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(res.StatusCode)
		io.Copy(w, res.Body)
	})}
	server.Serve(listener)
}
