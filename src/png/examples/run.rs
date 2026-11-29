// Native timing and output of the same code as the WebAssembly build: run IN OUT MODE
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&a[1]).unwrap();
    let t = std::time::Instant::now();
    let o = tabgarden_png::run(&data, a[3].parse().unwrap());
    eprintln!("status {} in {} out {} ms {}", o.status, data.len(), o.file.len(), t.elapsed().as_millis());
    if !o.file.is_empty() { std::fs::write(&a[2], &o.file).unwrap(); }
}
