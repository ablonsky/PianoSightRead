require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'CapacitorCoreMidi'
  s.version = package['version']
  s.summary = package['description']
  s.license = package['license']
  s.homepage = 'https://github.com/ablonsky/PianoSightRead'
  s.author = 'PianoSightRead Contributors'
  s.source = { :git => 'https://github.com/ablonsky/PianoSightRead.git', :tag => s.version.to_s }
  s.source_files = 'ios/Sources/**/*.{swift,h,m,c,cc,mm,cpp}'
  s.ios.deployment_target = '16.0'
  s.frameworks = 'CoreMIDI', 'CoreAudioKit', 'CoreBluetooth', 'UIKit'
  s.dependency 'Capacitor'
  s.swift_version = '5.9'
end
