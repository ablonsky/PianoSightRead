// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CapacitorCoreMidi",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CapacitorCoreMidi",
            targets: ["CoreMidiPlugin"]
        )
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")
    ],
    targets: [
        .target(
            name: "CoreMidiPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor")
            ],
            path: "ios/Sources/CoreMidiPlugin",
            linkerSettings: [
                .linkedFramework("CoreMIDI"),
                .linkedFramework("CoreAudioKit"),
                .linkedFramework("CoreBluetooth"),
                .linkedFramework("UIKit")
            ]
        )
    ]
)
