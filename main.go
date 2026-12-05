// Aryna Conversões — conversor KML/KMZ ⇄ Shapefile ⇄ GTM para Windows.
//
// Abre uma janela própria (WebView2, que já vem no Windows 10 e 11) com a
// interface da pasta web/, embutida no executável. Funciona sem internet.
// A pessoa escolhe a pasta onde os arquivos convertidos são gravados.
package main

import (
	"bytes"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
)

const nomeApp = "Aryna Conversões"

//go:embed web
var conteudo embed.FS

// Arquivo gerado pela página: caminho relativo e conteúdo em base64.
type Arquivo struct {
	Caminho string `json:"caminho"`
	Base64  string `json:"base64"`
}

type config struct {
	UltimaPasta string            `json:"ultimaPasta"`
	Prefs       map[string]string `json:"prefs,omitempty"` // escolhas da tela (formato, zip, fundo do mapa...)
}

func pastaDoApp(base string) string {
	d := filepath.Join(base, "ArynaConversoes")
	_ = os.MkdirAll(d, 0o755)
	return d
}

func arquivoConfig() string {
	base, err := os.UserConfigDir() // %APPDATA%
	if err != nil {
		base = os.TempDir()
	}
	return filepath.Join(pastaDoApp(base), "config.json")
}

func lerConfig() config {
	var c config
	if b, err := os.ReadFile(arquivoConfig()); err == nil {
		_ = json.Unmarshal(b, &c)
	}
	return c
}

var travaConfig sync.Mutex

// lê, altera e grava a configuração sem apagar o resto
func mudarConfig(f func(*config)) {
	travaConfig.Lock()
	defer travaConfig.Unlock()
	c := lerConfig()
	if c.Prefs == nil {
		c.Prefs = map[string]string{}
	}
	f(&c)
	gravarConfig(c)
}

func gravarConfig(c config) {
	if b, err := json.MarshalIndent(c, "", "  "); err == nil {
		_ = os.WriteFile(arquivoConfig(), b, 0o644)
	}
}

func existePasta(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

// Junta a pasta escolhida com um caminho relativo vindo da página,
// sem deixar sair da pasta escolhida.
func caminhoSeguro(pasta, relativo string) (string, error) {
	rel := filepath.Clean(filepath.FromSlash(relativo))
	if rel == "." || filepath.IsAbs(rel) || filepath.VolumeName(rel) != "" ||
		rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errors.New("nome de arquivo inválido: " + relativo)
	}
	return filepath.Join(pasta, rel), nil
}

func jsonTexto(t string) string {
	b, _ := json.Marshal(t)
	return string(b)
}

// Janela "Escolher pasta" do próprio Windows (SHBrowseForFolder), chamada direto.
// Antes usávamos a biblioteca go-common-file-dialog v1.2.0, mas ela derruba o programa
// (Exception 0xc0000005 em SetFolder e em Release).
var (
	shell32         = syscall.NewLazyDLL("shell32.dll")
	ole32           = syscall.NewLazyDLL("ole32.dll")
	user32dll       = syscall.NewLazyDLL("user32.dll")
	procBrowse      = shell32.NewProc("SHBrowseForFolderW")
	procPathFromID  = shell32.NewProc("SHGetPathFromIDListEx")
	procOleInit     = ole32.NewProc("OleInitialize")
	procCoTaskFree  = ole32.NewProc("CoTaskMemFree")
	procSendMessage = user32dll.NewProc("SendMessageW")
)

type browseInfo struct {
	Owner       uintptr
	Root        uintptr
	DisplayName *uint16
	Title       *uint16
	Flags       uint32
	Callback    uintptr
	LParam      uintptr
	Image       int32
}

func mostrarDialogoPasta(atual string, janela uintptr) (string, error) {
	_, _, _ = procOleInit.Call(0)
	nome := make([]uint16, 260)
	titulo, _ := syscall.UTF16PtrFromString("Escolha a pasta onde salvar os arquivos convertidos")
	var inicial *uint16
	if atual != "" && existePasta(atual) {
		inicial, _ = syscall.UTF16PtrFromString(atual)
	}
	// ao abrir, já seleciona a pasta atual
	cb := syscall.NewCallback(func(hwnd, msg, lp, dados uintptr) uintptr {
		const bffmInitialized, bffmSetSelectionW = 1, 0x467
		if msg == bffmInitialized && dados != 0 {
			_, _, _ = procSendMessage.Call(hwnd, bffmSetSelectionW, 1, dados)
		}
		return 0
	})
	const bifSoPastas, bifCaixaTexto, bifEstiloNovo = 0x1, 0x10, 0x40
	bi := browseInfo{Owner: janela, DisplayName: &nome[0], Title: titulo,
		Flags: bifSoPastas | bifCaixaTexto | bifEstiloNovo, Callback: cb, LParam: uintptr(unsafe.Pointer(inicial))}
	pidl, _, _ := procBrowse.Call(uintptr(unsafe.Pointer(&bi)))
	runtime.KeepAlive(inicial)
	runtime.KeepAlive(&bi)
	if pidl == 0 {
		return "", nil // cancelou
	}
	defer procCoTaskFree.Call(pidl)
	buf := make([]uint16, 32768)
	ok, _, _ := procPathFromID.Call(pidl, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0)
	if ok == 0 {
		return "", errors.New("escolha uma pasta do computador (não uma biblioteca ou local de rede virtual)")
	}
	return syscall.UTF16ToString(buf), nil
}

// Registro de erros em %LOCALAPPDATA%\ArynaConversoes\erros.log
func iniciarRegistro() {
	base, err := os.UserCacheDir()
	if err != nil {
		base = os.TempDir()
	}
	f, err := os.OpenFile(filepath.Join(pastaDoApp(base), "erros.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err == nil {
		log.SetOutput(f)
	}
}

func mensagem(texto string) {
	user32 := syscall.NewLazyDLL("user32.dll")
	box := user32.NewProc("MessageBoxW")
	t, _ := syscall.UTF16PtrFromString(texto)
	c, _ := syscall.UTF16PtrFromString(nomeApp)
	_, _, _ = box.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), 0x40) // MB_ICONINFORMATION
}

// Modo auxiliar: só mostra a janela "Escolher pasta" e escreve a pasta escolhida na saída.
func modoEscolherPasta(inicial, pai string) {
	runtime.LockOSThread()
	defer func() {
		if r := recover(); r != nil {
			log.Printf("janela de pasta: %v\n%s", r, debug.Stack())
			fmt.Fprintf(os.Stderr, "erro na janela de escolher pasta: %v", r)
			os.Exit(2)
		}
	}()
	h, _ := strconv.ParseUint(pai, 10, 64)
	pasta, err := mostrarDialogoPasta(inicial, uintptr(h))
	if err != nil {
		log.Printf("janela de pasta: %v", err)
		fmt.Fprint(os.Stderr, err.Error())
		os.Exit(2)
	}
	fmt.Print(pasta)
}

func main() {
	iniciarRegistro()
	if len(os.Args) >= 4 && os.Args[1] == "--escolher-pasta" {
		modoEscolherPasta(os.Args[2], os.Args[3])
		return
	}
	log.Printf("programa iniciado")
	defer func() {
		if r := recover(); r != nil {
			log.Printf("erro inesperado: %v\n%s", r, debug.Stack())
			mensagem(fmt.Sprintf("O programa encontrou um erro e precisa fechar:\n%v\n\nDetalhes em %%LOCALAPPDATA%%\\ArynaConversoes\\erros.log", r))
		}
	}()
	web, err := fs.Sub(conteudo, "web")
	if err != nil {
		mensagem("Erro interno: " + err.Error())
		return
	}

	// Servidor só dentro do próprio computador, para a janela carregar a interface.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		mensagem("Não consegui iniciar o programa: " + err.Error())
		return
	}
	arquivos := http.FileServer(http.FS(web))
	go func() {
		_ = http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-cache")
			arquivos.ServeHTTP(w, r)
		}))
	}()

	cache, err := os.UserCacheDir() // %LOCALAPPDATA%
	if err != nil {
		cache = os.TempDir()
	}

	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  filepath.Join(pastaDoApp(cache), "WebView2"),
		WindowOptions: webview2.WindowOptions{
			Title:  nomeApp,
			Width:  1280,
			Height: 860,
			IconId: 1,
			Center: true,
		},
	})
	if w == nil {
		mensagem("Este computador não tem o Microsoft Edge WebView2, que o programa usa para abrir a janela.\n\n" +
			"Instale o \"WebView2 Runtime\" no site da Microsoft (é gratuito) e abra o programa de novo.")
		return
	}
	defer w.Destroy()
	janela := uintptr(w.Window())

	// Pasta sugerida ao abrir: a última usada ou Documentos.
	// preferências da tela, gravadas no config.json (a memória do navegador embutido
	// não serve, porque o endereço interno muda a cada vez que o programa abre)
	_ = w.Bind("preferencias", func() map[string]string {
		c := lerConfig()
		if c.Prefs == nil {
			return map[string]string{}
		}
		return c.Prefs
	})
	_ = w.Bind("gravarPreferencia", func(chave, valor string) {
		mudarConfig(func(c *config) { c.Prefs[chave] = valor })
	})

	_ = w.Bind("pastaInicial", func() string {
		if c := lerConfig(); c.UltimaPasta != "" && existePasta(c.UltimaPasta) {
			return c.UltimaPasta
		}
		if home, err := os.UserHomeDir(); err == nil {
			if d := filepath.Join(home, "Downloads"); existePasta(d) {
				return d
			}
		}
		return ""
	})

	// A janela "Escolher pasta" abre num processo separado (o próprio programa com --escolher-pasta).
	// Assim, se a janela do Windows der problema, o Aryna não fecha. A resposta volta em window.__fimPasta.
	_ = w.Bind("escolherPastaInicio", func(atual string, id int) {
		go func() {
			pasta, msg := "", ""
			exe, err := os.Executable()
			if err == nil {
				// tenta presa à janela do programa; se falhar, tenta solta
				for _, pai := range []string{strconv.FormatUint(uint64(janela), 10), "0"} {
					cmd := exec.Command(exe, "--escolher-pasta", atual, pai)
					var saida, erros bytes.Buffer
					cmd.Stdout, cmd.Stderr = &saida, &erros
					err = cmd.Run()
					pasta, msg = strings.TrimSpace(saida.String()), ""
					if err == nil {
						break
					}
					msg = strings.TrimSpace(erros.String())
					if msg == "" {
						msg = "a janela de escolher pasta fechou com erro (" + err.Error() + ")"
					}
					log.Printf("escolher pasta (pai %s): %s", pai, msg)
				}
			} else {
				msg = err.Error()
			}
			if msg != "" {
				log.Printf("escolher pasta: %s", msg)
			} else if pasta != "" {
				mudarConfig(func(c *config) { c.UltimaPasta = pasta })
			}
			w.Dispatch(func() {
				w.Eval(fmt.Sprintf("window.__fimPasta(%d,%s,%s)", id, jsonTexto(pasta), jsonTexto(msg)))
			})
		}()
	})
	w.Init(`(function(){var n=0,p={};
window.__fimPasta=function(id,pasta,erro){var r=p[id];delete p[id];if(!r)return;if(erro)r.rej(erro);else r.res(pasta);};
window.escolherPasta=function(atual){return new Promise(function(res,rej){var id=++n;p[id]={res:res,rej:rej};window.escolherPastaInicio(atual||"",id);});};})();`)

	_ = w.Bind("arquivosExistentes", func(pasta string, caminhos []string) []string {
		existentes := []string{}
		for _, c := range caminhos {
			if p, err := caminhoSeguro(pasta, c); err == nil {
				if _, err := os.Stat(p); err == nil {
					existentes = append(existentes, c)
				}
			}
		}
		return existentes
	})

	_ = w.Bind("salvarArquivos", func(pasta string, lista []Arquivo) ([]string, error) {
		if !existePasta(pasta) {
			return nil, errors.New("a pasta escolhida não existe mais: " + pasta)
		}
		gravados := []string{}
		for _, a := range lista {
			destino, err := caminhoSeguro(pasta, a.Caminho)
			if err != nil {
				return gravados, err
			}
			dados, err := base64.StdEncoding.DecodeString(a.Base64)
			if err != nil {
				return gravados, err
			}
			if err := os.MkdirAll(filepath.Dir(destino), 0o755); err != nil {
				return gravados, err
			}
			if err := os.WriteFile(destino, dados, 0o644); err != nil {
				return gravados, errors.New("não consegui gravar " + destino + ": " + err.Error())
			}
			gravados = append(gravados, destino)
		}
		mudarConfig(func(c *config) { c.UltimaPasta = pasta })
		return gravados, nil
	})

	_ = w.Bind("abrirPasta", func(pasta string) error {
		if !existePasta(pasta) {
			return errors.New("pasta não encontrada")
		}
		return exec.Command("explorer.exe", pasta).Start()
	})

	w.Navigate("http://" + ln.Addr().String() + "/")
	w.Run()
}
